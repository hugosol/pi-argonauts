use crate::common::{TestServer, post_json_over_tcp};
use serde_json::Value;

pub(super) async fn reload(server: &TestServer) -> Value {
    let reply = post_json_over_tcp(server.addr(), "/api/suite-definitions/reload", "{}").await;
    assert_eq!(reply.status, 200, "{}", reply.body);
    serde_json::from_str(&reply.body).unwrap()
}
