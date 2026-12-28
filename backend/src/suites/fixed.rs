use serde::Serialize;
use crate::tasks::Harness;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SuiteType { System, Common, Feature }

pub(super) struct Fixed {
    pub harness: Harness,
    pub system: &'static str,
    pub common: &'static str,
    pub system_name: &'static str,
    pub common_name: &'static str,
}

pub(super) const HOSTS: [Fixed; 2] = [
    Fixed { harness: Harness::Pi, system: "pi-system", common: "pi-common", system_name: "Pi System", common_name: "Pi Common" },
    Fixed { harness: Harness::Omp, system: "omp-system", common: "omp-common", system_name: "OMP System", common_name: "OMP Common" },
];

pub(super) fn host(harness: Harness) -> &'static Fixed {
    match harness {
        Harness::Pi => &HOSTS[0],
        Harness::Omp => &HOSTS[1],
        Harness::PiDurable => unreachable!("pi-durable has no Suite"),
    }
}

impl SuiteType {
    pub(super) fn of(id: &str) -> Self {
        for fixed in &HOSTS {
            if id == fixed.system { return Self::System; }
            if id == fixed.common { return Self::Common; }
        }
        Self::Feature
    }
}

pub(super) struct Builtin {
    pub id: &'static str,
    pub path: &'static str,
    pub harness: Harness,
    pub condition: Option<&'static str>,
}

macro_rules! entry {
    ($host:ident, $id:literal, $suffix:literal, $condition:expr) => {
        Builtin { id: $id, path: concat!("lib/extensions/", $id, $suffix), harness: Harness::$host, condition: $condition }
    };
}

pub(super) const BUILTINS: &[Builtin] = &[
    entry!(Pi, "pi-connect-argo", ".mjs", Some("受管接入")),
    entry!(Pi, "pi-herdr-agent-state", ".ts", Some("仅 Herdr TUI")),
    entry!(Pi, "pi-node-agent", ".mjs", Some("节点分步交接")),
    entry!(Pi, "pi-chief-report", ".mjs", Some("chief 直接委派单次交付")),
    entry!(Pi, "pi-suite", ".mjs", Some("Pi 受管会话")),
    entry!(Pi, "pi-model-cost", ".mjs", None),
    entry!(Omp, "omp-connect-argo", ".mjs", Some("受管接入")),
    entry!(Omp, "omp-herdr-agent-state", ".ts", Some("仅 Herdr TUI")),
    entry!(Omp, "omp-node-agent", ".mjs", Some("节点分步交接")),
    entry!(Omp, "omp-chief-report", ".mjs", Some("chief 直接委派单次交付")),
    entry!(Omp, "omp-model-cost", ".mjs", None),
];

pub(crate) fn builtins(harness: Harness) -> impl Iterator<Item = (&'static str, &'static str)> {
    BUILTINS.iter().filter(move |entry| entry.harness == harness).map(|entry| (entry.id, entry.path))
}
