use std::borrow::Cow;

use serde_json::Value;

use super::Message;

pub(super) fn message(entry: &Value, harness: &str) -> Option<Message> {
    let (body, role) = match entry["type"].as_str()? {
        "message" => {
            let body = &entry["message"];
            (body, body["role"].as_str()?)
        }
        "custom_message" => (entry, "custom"),
        _ => return None,
    };
    if body["synthetic"] == true || body["display"] == false {
        return None;
    }

    let (role, text) = match role {
        "assistant" => ("assistant", content_text(&body["content"])?),
        "user" => {
            if !body["parentIrc"].is_null()
                || (!body["attribution"].is_null() && body["attribution"] != "user")
            {
                return None;
            }
            let raw = content_text(&body["content"])?;
            let text = match harness {
                "pi" => pi_skill(&raw).map(Cow::Owned).unwrap_or(raw),
                _ => raw,
            };
            ("user", text)
        }
        "custom" if harness == "omp" && body["attribution"] == "user" => {
            let text = match body["customType"].as_str()? {
                "skill-prompt" => omp_skill(&body["details"])?,
                "collab-prompt" => content_text(&body["content"])?,
                _ => return None,
            };
            ("user", text)
        }
        _ => return None,
    };
    if text.trim().is_empty() {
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
        timestamp,
    })
}

fn content_text(content: &Value) -> Option<Cow<'_, str>> {
    if let Some(text) = content.as_str() {
        return Some(Cow::Borrowed(text));
    }
    let mut parts = content
        .as_array()?
        .iter()
        .filter(|part| part["type"] == "text")
        .filter_map(|part| part["text"].as_str());
    let mut text = Cow::Borrowed(parts.next()?);
    for part in parts {
        text.to_mut().push_str(part);
    }
    Some(text)
}

fn skill_call(name: &str, args: Option<&str>) -> String {
    match args.filter(|args| !args.is_empty()) {
        Some(args) => format!("/skill:{name} {args}"),
        None => format!("/skill:{name}"),
    }
}

fn pi_skill(text: &str) -> Option<String> {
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
    Some(skill_call(name, args))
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
    use super::message;
    use serde_json::{Value, json};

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
