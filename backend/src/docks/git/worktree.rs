//! 关联工作树由 Git 管理。删除时重新核对登记根和 Git 的登记，不信任首页缓存。
use crate::files::FileStore;
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use std::sync::OnceLock;

use super::scheduler::{GitScheduler, WriteOutcome};
use super::{GitCommand, GitError, WorktreeKey, command_failed, head_oid, worktree_root};
use crate::docks;

impl WriteOutcome for Result<(), GitError> {
    fn termination_unconfirmed(&self) -> bool {
        self.as_ref().is_err_and(GitError::termination_unconfirmed)
    }
}

fn with_write(
    registered_root: &str,
    command: GitCommand<'_>,
    scheduler: &GitScheduler,
    write: impl FnOnce(&Path) -> Result<(), GitError>,
) -> Result<(), GitError> {
    let root = worktree_root(registered_root, command)?
        .ok_or_else(|| GitError::Failed("Dock 不是 Git 工作树根目录。".into()))?;
    let permit = scheduler
        .try_write(&WorktreeKey::registered(registered_root))
        .ok_or_else(|| GitError::Failed("该工作树已有 Git 写操作正在执行。".into()))?;
    permit.finish(write(&root))
}

pub(crate) fn add_worktree(
    source: &str,
    target: &Path,
    branch: &str,
    command: GitCommand<'_>,
    scheduler: &GitScheduler,
) -> Result<(), GitError> {
    with_write(source, command, scheduler, |root| {
        // --branch 会展开 @{-1} 等简写。只接受 Git 按原文确认的分支名。
        let checked = command.run_checked(root, &["check-ref-format", "--branch", branch])?;
        if branch == "@" || checked.stdout.strip_suffix(b"\n") != Some(branch.as_bytes()) {
            return Err(GitError::Failed("请输入新分支的完整名称，不能使用 Git 简写。".into()));
        }
        let reference = format!("refs/heads/{branch}");
        let existing = command.run(root, &["show-ref", "--verify", "--quiet", &reference])?;
        match existing.status.code() {
            Some(0) => return Err(GitError::Failed(format!("本地分支 {branch} 已存在。"))),
            Some(1) => {}
            _ => return Err(command_failed("git show-ref --verify", &existing)),
        }
        let head = head_oid(root, command)?
            .ok_or_else(|| GitError::Failed("来源 Dock 尚无提交，无法创建关联工作树。".into()))?;

        // Git 本身允许复用空目录。原子创建，避免接管检查后才出现的目录。
        FileStore::default().with(&[target.to_path_buf()], |files| {
            files.check_directory_path(target)?;
            files.create_dir(target)
        }).flatten().map_err(|error| {
            GitError::Failed(format!("无法创建工作树目录 {}：{error}", target.display()))
        })?;
        command.run_checked(
            root,
            &[
                "worktree", "add", "--no-track", "-b", branch, "--", &docks::display_path(target),
                &head,
            ],
        )?;
        Ok(())
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SourceSummary {
    #[serde(skip_serializing_if = "Option::is_none")]
    source_dock_id: Option<String>,
    source_candidates: Vec<Candidate>,
    merge: Merge,
}

#[derive(Debug, Clone, Serialize)]
struct Candidate {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    branch: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Merge {
    Unset,
    Unavailable,
    NoBranch,
    Synced { branch: String },
    Merged { branch: String },
    Unmerged { branch: String, count: u64 },
}

#[derive(Debug)]
pub(super) struct Linked {
    head: String,
    others: HashMap<String, Target>,
}

#[derive(Debug)]
struct Target {
    head: String,
    branch: Option<String>,
    // 同一份摘要的并发读取共享一次比较；只计算实际选中的来源。
    count: OnceLock<Result<u64, GitError>>,
}

pub(super) fn linked(root: &Path, command: GitCommand<'_>) -> Result<Option<Linked>, GitError> {
    // 子模块和独立 git-dir 也使用 .git 文件，不能据此认定。
    if !root.join(".git").is_file() {
        return Ok(None);
    }
    let list = command.run_checked(root, &["worktree", "list", "--porcelain", "-z"])?;
    let records = std::str::from_utf8(&list.stdout)
        .map_err(|_| GitError::Failed("无法解析 Git 工作树列表中的路径。".into()))?;
    let own = docks::path_key(&docks::display_path(root));
    let mut head = None;
    let mut others = HashMap::new();
    for (index, record) in records.split("\0\0").enumerate() {
        let mut fields = record.split('\0');
        let Some(path) = fields.next().and_then(|line| line.strip_prefix("worktree ")) else { continue };
        let Some(oid) = fields.next().and_then(|line| line.strip_prefix("HEAD ")) else { continue };
        let key = docks::path_key(path);
        if key == own {
            // 第一项始终是主工作树或裸仓库。
            if index == 0 { return Ok(None); }
            head = Some(oid.to_owned());
            continue;
        }
        if fields.clone().any(|line| line.starts_with("prunable")) { continue; }
        let branch = fields.find_map(|line| line.strip_prefix("branch refs/heads/"));
        others.insert(key, Target {
            head: oid.to_owned(), branch: branch.map(str::to_owned), count: OnceLock::new(),
        });
    }
    Ok(head.map(|head| Linked { head, others }))
}

impl Linked {
    fn target(&self, path: &str) -> Option<&Target> {
        let target = self.others.get(&docks::path_key(path))?;
        Path::new(path).join(".git").exists().then_some(target)
    }

    pub(super) fn project(
        &self, dock: &docks::RegisteredDock, docks: &[docks::RegisteredDock], command: GitCommand<'_>,
    ) -> SourceSummary {
        let mut source_candidates = Vec::new();
        let mut merge = if dock.source_dock_id.is_some() { Merge::Unavailable } else { Merge::Unset };
        for other in docks {
            let Some(target) = self.target(&other.path) else { continue };
            if docks::would_cycle(docks, &dock.id, &other.id) { continue; }
            source_candidates.push(Candidate { id: other.id.clone(), branch: target.branch.clone() });
            if dock.source_dock_id.as_ref() == Some(&other.id) {
                merge = self.compare(Path::new(&dock.path), target, command);
            }
        }
        SourceSummary { source_dock_id: dock.source_dock_id.clone(), source_candidates, merge }
    }

    fn compare(&self, root: &Path, target: &Target, mut command: GitCommand<'_>) -> Merge {
        let Some(branch) = target.branch.clone() else { return Merge::NoBranch };
        if target.head.bytes().all(|b| b == b'0') || self.head.bytes().all(|b| b == b'0') {
            return Merge::Unavailable;
        }
        if self.head == target.head { return Merge::Synced { branch }; }
        let count = target.count.get_or_init(|| {
            command.local_review = true;
            let range = format!("{}..{}", target.head, self.head);
            let output = command.run_checked(root, &["rev-list", "--count", &range, "--"])?;
            String::from_utf8_lossy(&output.stdout).trim().parse()
                .map_err(|_| GitError::Failed("无法解析 Git 未合入提交数。".into()))
        });
        match count {
            Ok(0) => Merge::Merged { branch },
            Ok(count) => Merge::Unmerged { branch, count: *count },
            Err(_) => Merge::Unavailable,
        }
    }
}

pub(crate) fn validate_worktree_source(
    root: &str, source: Option<&str>, command: GitCommand<'_>,
) -> Result<bool, GitError> {
    let Some(root) = worktree_root(root, command)? else { return Ok(false) };
    let Some(linked) = linked(&root, command)? else { return Ok(false) };
    let Some(source) = source else { return Ok(true) };
    if linked.target(source).is_none() { return Ok(false); }
    let Some(source) = worktree_root(source, command)? else { return Ok(false) };
    // 工作树目录可能在 Git 清理旧记录之前就被另一个仓库复用。
    let args = &["rev-parse", "--path-format=absolute", "--git-common-dir"];
    let left = command.run_checked(&root, args)?;
    let right = command.run_checked(&source, args)?;
    Ok(docks::same_path(String::from_utf8_lossy(&left.stdout).trim_end(), String::from_utf8_lossy(&right.stdout).trim_end()))
}

pub(crate) fn remove_worktree(
    root: &str,
    command: GitCommand<'_>,
    scheduler: &GitScheduler,
) -> Result<(), GitError> {
    with_write(root, command, scheduler, |directory| {
        if linked(directory, command)?.is_none() {
            return Err(GitError::Failed("只能删除 Git 关联工作树，不能删除主工作树或普通目录。".into()));
        }
        let status = command.run_checked(
            directory,
            &[
                "status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignored=no",
                "--ignore-submodules=none",
            ],
        )?;
        if !status.stdout.is_empty() {
            return Err(GitError::Failed("工作树有未提交的变更或未跟踪的文件，不能删除。".into()));
        }

        // Windows 不能删除进程的当前目录。从共享 Git 目录执行，让 Git 再次检查锁和变更。
        let common = command.run_checked(
            directory,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )?;
        let common = std::str::from_utf8(&common.stdout)
            .map_err(|_| GitError::Failed("无法解析 Git 共享目录。".into()))?
            .trim_end_matches(['\r', '\n']);
        if !Path::new(common).is_absolute() {
            return Err(GitError::Failed("Git 未返回共享目录的绝对路径。".into()));
        }
        command.run_checked(
            Path::new(common),
            &[
                "--git-dir", common, "-c", "status.showUntrackedFiles=normal",
                "worktree", "remove", "--", root,
            ],
        )?;
        Ok(())
    })
}
