use std::{borrow::Cow, env, path::{Path, PathBuf}};

use serde_json::Value;

use super::{Image, Message};

fn hidden(value: &Value) -> bool {
    value["synthetic"] == true || value["display"] == false || value["hidden"] == true
}

pub(super) fn message(entry: &Value, harness: &str, file: &Path) -> Option<Message> {
    let (body, role) = match entry["type"].as_str()? {
        "message" => {
            let body = &entry["message"];
            (body, body["role"].as_str()?)
        }
        "custom_message" => (entry, "custom"),
        _ => return None,
    };
    if hidden(body) || hidden(entry) {
        return None;
    }

    let omp_file = (harness == "omp").then_some(file);
    let mut images = Vec::new();
    let (role, text) = match role {
        "assistant" => ("assistant", content_text(body, &mut images, omp_file)?),
        "user" => {
            if !body["parentIrc"].is_null()
                || (!body["attribution"].is_null() && body["attribution"] != "user")
            {
                return None;
            }
            let raw = content_text(body, &mut images, omp_file)?;
            let text = match harness {
                "pi" => pi_skill(&raw, &mut images).map(Cow::Owned).unwrap_or(raw),
                _ => raw,
            };
            ("user", text)
        }
        "custom" if harness == "omp" && body["attribution"] == "user" => {
            let text = match body["customType"].as_str()? {
                "skill-prompt" => omp_skill(&body["details"])?,
                "collab-prompt" => content_text(body, &mut images, omp_file)?,
                _ => return None,
            };
            ("user", text)
        }
        _ => return None,
    };
    if images.is_empty() && text.trim().is_empty() {
        return None;
    }
    let timestamp = [&body["timestamp"], &entry["timestamp"]]
        .into_iter()
        .find(|time| time.is_number() || time.as_str().is_some_and(|s| !s.trim().is_empty()))
        .cloned();
    Some(Message {
        id: entry["id"].as_str()?.to_owned(),
        role,
        text: text.into_owned(),
        images,
        timestamp,
        kept: false,
    })
}

fn content_text<'a>(body: &'a Value, images: &mut Vec<Image>, omp_file: Option<&Path>) -> Option<Cow<'a, str>> {
    let content = &body["content"];
    if let Some(text) = content.as_str() {
        return Some(Cow::Borrowed(text));
    }
    let mut text = Cow::Borrowed("");
    let mut counted = 0;
    let mut offset = 0;
    for part in content.as_array()?.iter().filter(|part| !hidden(part)) {
        match part["type"].as_str() {
            Some("text") => {
                let Some(next) = part["text"].as_str() else { continue; };
                if text.is_empty() { text = Cow::Borrowed(next); }
                else { text.to_mut().push_str(next); }
            }
            Some("image") => {
                let Some(src) = image_src(part, omp_file) else { continue; };
                offset += text[counted..].encode_utf16().count();
                counted = text.len();
                images.push(Image { offset, src });
            }
            _ => {}
        }
    }
    Some(text)
}

// OMP's sessions/<cwd bucket>/ and extensionless blobs/<sha256> share
// one data root, even under a named profile. A custom journal outside
// sessions/ still uses OMP's configured store, never the project cwd.
fn omp_data_dir(file: &Path) -> Option<PathBuf> {
    if let Some(sessions) = file.ancestors().find(|p| p.file_name().is_some_and(|s| s.eq_ignore_ascii_case("sessions"))) {
        return sessions.parent().map(Path::to_owned);
    }
    let profile = env::var("OMP_PROFILE").or_else(|_| env::var("PI_PROFILE")).ok();
    let profile = profile.as_deref().map(str::trim).filter(|name| !name.is_empty() && *name != "default");
    if profile.is_none()
        && let Some(dir) = env::var_os("OMP_CODING_AGENT_DIR").or_else(|| env::var_os("PI_CODING_AGENT_DIR"))
        && Path::new(&dir).is_absolute()
    {
        return Some(dir.into());
    }
    let mut dir = env::home_dir()?;
    dir.push(env::var_os("OMP_CONFIG_DIR").or_else(|| env::var_os("PI_CONFIG_DIR")).unwrap_or_else(|| ".omp".into()));
    if let Some(name) = profile {
        dir.push("profiles");
        dir.push(name);
    }
    dir.push("agent");
    Some(dir)
}

fn image_src(part: &Value, omp_file: Option<&Path>) -> Option<String> {
    let data = part["data"].as_str()?;
    if let Some(hash) = data.strip_prefix("blob:sha256:") {
        if hash.len() != 64 || !hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
            return None;
        }
        let mut path = omp_data_dir(omp_file?)?;
        path.push("blobs");
        path.push(hash);
        return path.into_os_string().into_string().ok();
    }
    let mime = part["mimeType"].as_str()?;
    if !matches!(mime,
        "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/avif" | "image/apng" |
        "image/svg+xml" | "image/bmp" | "image/x-icon" | "image/vnd.microsoft.icon"
    ) {
        return None;
    }
    let payload = data.trim_end_matches('=');
    if payload.is_empty() || data.len() - payload.len() > 2 || !data.len().is_multiple_of(4)
        || !payload.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/'))
    {
        return None;
    }
    Some(["data:", mime, ";base64,", data].concat())
}

fn skill_call(name: &str, args: Option<&str>) -> String {
    match args.filter(|args| !args.is_empty()) {
        Some(args) => format!("/skill:{name} {args}"),
        None => format!("/skill:{name}"),
    }
}

fn pi_skill(text: &str, images: &mut [Image]) -> Option<String> {
    let (header, body) = text.strip_prefix("<skill name=\"")?.split_once("\">\n")?;
    let (name, location) = header.split_once("\" location=\"")?;
    if name.is_empty() || location.is_empty() || name.contains('"') || location.contains('"') {
        return None;
    }
    let args = match body.split_once("\n</skill>\n\n") {
        Some((_, args)) => Some(args),
        None if body.ends_with("\n</skill>") => None,
        None => return None,
    };
    let call = skill_call(name, args);
    if !images.is_empty() {
        // Pi replaces the invocation prefix, leaving the submitted arguments intact.
        let suffix = args.map_or(0, str::len);
        let before = text[..text.len() - suffix].encode_utf16().count();
        let after = call[..call.len() - suffix].encode_utf16().count();
        for image in images.iter_mut().filter(|image| image.offset != 0) {
            image.offset = after + image.offset.saturating_sub(before);
        }
    }
    Some(call)
}

fn omp_skill(details: &Value) -> Option<Cow<'_, str>> {
    // The submitted draft can contain an inline skill. The message content is its expansion.
    if let Some(prompt) = details["prompt"].as_str().filter(|s| !s.trim().is_empty()) {
        return Some(Cow::Borrowed(prompt));
    }
    let args = details["args"].as_str();
    match details["name"].as_str().filter(|s| !s.trim().is_empty()) {
        Some(name) => Some(Cow::Owned(skill_call(name, args))),
        None => args.map(Cow::Borrowed),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    fn message(entry: &Value, harness: &str) -> Option<super::Message> {
        super::message(entry, harness, std::path::Path::new("sessions/test/s.jsonl"))
    }

    fn entry(body: Value) -> Value {
        json!({"type": "message", "id": "m1", "message": body})
    }

    #[test]
    fn user_text_preserves_whitespace_time_and_separate_identical_submissions() {
        let mut first = entry(json!({"role": "user", "content": "  问题\r\n\n继续  "}));
        let mut second = first.clone();
        first["timestamp"] = json!("2026-01-02T03:04:05Z");
        second["id"] = json!("m2");
        for harness in ["pi", "omp"] {
            let a = message(&first, harness).unwrap();
            let b = message(&second, harness).unwrap();
            assert_eq!((a.id.as_str(), b.id.as_str()), ("m1", "m2"));
            assert_eq!((a.role, b.role), ("user", "user"));
            assert_eq!(a.text, "  问题\r\n\n继续  ");
            assert_eq!(b.text, a.text);
            assert_eq!(a.timestamp, Some(json!("2026-01-02T03:04:05Z")));
            assert_eq!(b.timestamp, None);
        }
    }

    #[test]
    fn assistant_text_retains_block_order_without_tool_or_reasoning_fields() {
        let mut record = entry(json!({
            "role": "assistant", "timestamp": 123, "content": [
                {"type": "thinking", "thinking": "hidden", "text": "also hidden"},
                {"type": "text", "text": "开"},
                {"type": "toolCall", "text": "call", "arguments": {"text": "private"}},
                {"type": "redactedThinking", "data": "hidden"},
                {"type": "text", "text": "头\n\n    code\n"}
            ]
        }));
        record["timestamp"] = json!("2026-01-02T03:04:05Z");
        for harness in ["pi", "omp"] {
            let reply = message(&record, harness).unwrap();
            assert_eq!(reply.role, "assistant");
            assert_eq!(reply.text, "开头\n\n    code\n");
            assert_eq!(reply.timestamp, Some(json!(123)));
        }
    }

    #[test]
    fn only_visible_native_image_blocks_can_supply_images() {
        let image = json!({"type":"image", "mimeType":"image/png", "data":"AQID"});
        for harness in ["pi", "omp"] {
            for mime in ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/apng",
                "image/svg+xml", "image/bmp", "image/x-icon", "image/vnd.microsoft.icon"] {
                let input = entry(json!({"role":"assistant", "content":[{"type":"image", "mimeType":mime, "data":"AQID"}]}));
                let reply = message(&input, harness).unwrap();
                assert_eq!(reply.text, "");
                assert_eq!(reply.images[0].src, format!("data:{mime};base64,AQID"));
            }
            for body in [
                json!({"role":"toolResult", "toolName":"read", "content":[image]}),
                json!({"role":"user", "synthetic":true, "content":[image]}),
                json!({"role":"assistant", "display":false, "content":[image]}),
                json!({"role":"user", "attribution":"agent", "content":[image]}),
                json!({"role":"user", "parentIrc":{}, "content":[image]}),
                json!({"role":"assistant", "content":[
                    {"type":"thinking", "mimeType":"image/png", "data":"AQID"},
                    {"type":"toolCall", "arguments":image},
                    {"type":"image", "mimeType":"text/html", "data":"AQID"},
                    {"type":"image", "mimeType":"image/png", "src":"file:///photo.png"},
                    {"type":"image", "mimeType":"image/jpeg", "data":"https://example.invalid/a"},
                    {"type":"image", "mimeType":"image/png", "data":""},
                    {"type":"image", "mimeType":"image/png", "data":"A=B="},
                    {"type":"image", "mimeType":"image/png", "data":"AQID", "hidden":true}
                ]}),
            ] {
                assert!(message(&entry(body), harness).is_none());
            }
        }
    }

    #[test]
    fn image_offsets_follow_projected_skill_text_without_exposing_expansions() {
        let image = json!({"type":"image", "mimeType":"image/png", "data":"AQID"});
        let blocks = json!([
            image, {"type":"text", "text":"<skill name=\"test\" location=\"a\">\nprivate\n</skill>\n\n甲"},
            image, {"type":"text", "text":"乙"}, image
        ]);
        let pi = message(&entry(json!({"role":"user", "content":blocks})), "pi").unwrap();
        assert_eq!(pi.text, "/skill:test 甲乙");
        assert_eq!(pi.images.iter().map(|i| i.offset).collect::<Vec<_>>(), [0, 13, 14]);
        let skill = json!({"type":"custom_message", "id":"s", "customType":"skill-prompt",
            "attribution":"user", "content":blocks, "details":{"prompt":"/skill:test 甲乙"}});
        let omp = message(&skill, "omp").unwrap();
        assert_eq!(omp.text, pi.text);
        assert!(omp.images.is_empty());
    }

    #[test]
    fn even_narration_and_summary_flags_cannot_expose_thinking() {
        let record = entry(json!({"role": "assistant", "content": [
            {"type": "thinking", "thinking": "private", "summary": true},
            {"type": "thinking", "thinking": "说明\n", "narration": true},
            {"type": "text", "text": "答复"}
        ]}));
        for harness in ["pi", "omp"] {
            assert_eq!(message(&record, harness).unwrap().text, "答复");
        }
    }

    #[test]
    fn non_dialogue_entries_and_internal_inputs_have_no_visible_message() {
        for record in [
            json!({"type": "compaction", "id": "c", "summary": "summary"}),
            json!({"type": "branch_summary", "id": "s", "summary": "summary"}),
            entry(json!({"role": "system", "content": "instructions"})),
            entry(json!({"role": "developer", "content": "internal"})),
            entry(json!({"role": "toolResult", "content": "result"})),
            entry(json!({"role": "user", "content": "redirect", "attribution": "agent"})),
            entry(json!({"role": "user", "content": "auto", "synthetic": true})),
            entry(json!({"role": "user", "content": "peer", "parentIrc": {"from": "parent"}})),
            entry(json!({"role": "user", "content": [{"type": "image", "data": "photo"}]})),
            entry(json!({"role": "assistant", "content": [{"type": "toolCall", "text": "tool"}]})),
            entry(json!({"role": "assistant", "content": "  \n"})),
        ] {
            for harness in ["pi", "omp"] {
                assert!(message(&record, harness).is_none(), "{harness}: {record}");
            }
        }
    }

    #[test]
    fn pi_skill_keeps_the_invocation_and_following_input_but_not_the_expansion() {
        let block = "<skill name=\"check\" location=\"C:/skills/check/SKILL.md\">\nReferences are relative to C:/skills/check.\n\nprivate\n</skill>";
        for (suffix, expected) in [("", "/skill:check"), ("\n\n甲\n乙", "/skill:check 甲\n乙")] {
            let record = entry(json!({"role": "user", "content": [
                {"type": "text", "text": format!("{block}{suffix}")}, {"type": "image"}
            ]}));
            assert_eq!(message(&record, "pi").unwrap().text, expected);
        }
        let quote = format!("请解释\n{block}");
        let record = entry(json!({"role": "user", "content": quote}));
        assert_eq!(message(&record, "pi").unwrap().text, quote);
    }

    #[test]
    fn omp_skill_prefers_the_submitted_draft_and_never_falls_back_to_expanded_content() {
        let mut skill = json!({
            "type": "custom_message", "id": "s", "customType": "skill-prompt",
            "attribution": "user", "content": "expanded instructions", "display": true,
            "details": {"name": "check", "args": "甲\n乙", "prompt": "甲 /skill:check\n乙"}
        });
        let input = message(&skill, "omp").unwrap();
        assert_eq!(input.role, "user");
        assert_eq!(input.text, "甲 /skill:check\n乙");
        skill["details"]["prompt"] = Value::Null;
        assert_eq!(message(&skill, "omp").unwrap().text, "/skill:check 甲\n乙");
        skill["details"] = Value::Null;
        assert!(message(&skill, "omp").is_none());
    }

    #[test]
    fn omp_requires_explicit_user_ownership_for_skill_and_collab_prompts() {
        for kind in ["collab-prompt", "skill-prompt"] {
            let mut custom = json!({
                "type": "custom_message", "id": "p", "customType": kind, "display": true,
                "content": [{"type": "text", "text": "协作\n"}, {"type": "image"},
                            {"type": "text", "text": "补充"}],
                "details": {"name": "check", "from": "guest"}
            });
            assert!(message(&custom, "omp").is_none());
            custom["attribution"] = json!("agent");
            assert!(message(&custom, "omp").is_none());
            custom["attribution"] = json!("user");
            assert!(message(&custom, "pi").is_none());
            let input = message(&custom, "omp").unwrap();
            assert_eq!(input.role, "user");
            let expected = if kind == "skill-prompt" { "/skill:check" } else { "协作\n补充" };
            assert_eq!(input.text, expected);
            custom["display"] = json!(false);
            assert!(message(&custom, "omp").is_none());
        }
        let injected = entry(json!({
            "role": "custom", "customType": "btw-inject", "attribution": "user",
            "display": true, "content": "side answer"
        }));
        assert!(message(&injected, "omp").is_none());
    }
}
