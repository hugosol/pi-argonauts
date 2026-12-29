use serde_json::{Value, json};

// Resume may change only the selected record's connection time, its group's
// maximum and their positions. Compare the entire public page after that move.
pub fn assert_reconnected(mut before: Value, after: &Value, harness: &str, id: &str) {
    let groups = before["sessions"].as_array_mut().unwrap();
    let (group, record) = groups.iter().enumerate().find_map(|(index, row)| {
        row["records"].as_array().unwrap().iter()
            .position(|r| r["harness"] == harness && r["sessionId"] == id)
            .map(|record| (index, record))
    }).expect("selected native history");
    groups[..=group].rotate_right(1);
    let selected = &mut groups[0];
    let connected = after["sessions"][0]["lastConnectedAt"].as_u64().unwrap();
    assert!(connected >= selected["firstRecordedAt"].as_u64().unwrap());
    selected["lastConnectedAt"] = json!(connected);
    let records = selected["records"].as_array_mut().unwrap();
    records[..=record].rotate_right(1);
    records[0]["lastConnectedAt"] = json!(connected);
    assert_eq!(&before, after);
}
