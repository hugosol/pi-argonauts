CREATE TABLE agents (
    agent_id TEXT PRIMARY KEY,
    title TEXT,
    memo TEXT,
    root_harness TEXT,
    root_session_id TEXT,
    first_recorded_at INTEGER NOT NULL,
    UNIQUE (root_harness, root_session_id)
) STRICT;

CREATE TABLE sessions (
    harness TEXT NOT NULL,
    session_id TEXT NOT NULL,
    agent_id TEXT REFERENCES agents(agent_id),
    cwd TEXT,
    session_name TEXT,
    launch_title TEXT,
    session_file TEXT,
    startup_identity_path TEXT,
    source_task_id TEXT,
    launch_options TEXT,
    first_recorded_at INTEGER NOT NULL,
    last_connected_at INTEGER,
    PRIMARY KEY (harness, session_id)
) STRICT;

CREATE INDEX agents_by_time ON agents(first_recorded_at DESC, agent_id);
CREATE INDEX sessions_by_agent ON sessions(agent_id, last_connected_at DESC);
CREATE INDEX ungrouped_by_time ON sessions(first_recorded_at DESC, harness, session_id)
    WHERE agent_id IS NULL;

CREATE TABLE inner_agents (
    agent_id TEXT PRIMARY KEY,
    conversation_id INTEGER NOT NULL,
    anchor_conversation_id INTEGER,
    launch_run_id TEXT,
    runtime_kind TEXT NOT NULL,
    purpose TEXT,
    name TEXT NOT NULL,
    dock_id TEXT NOT NULL,
    cwd TEXT NOT NULL,
    model TEXT NOT NULL,
    thinking TEXT NOT NULL,
    source_task_id TEXT,
    launch_options TEXT,
    instructions TEXT,
    first_recorded_at INTEGER NOT NULL,
    memo TEXT
) STRICT;

CREATE INDEX inner_agents_by_time ON inner_agents(first_recorded_at DESC, agent_id);

CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL CHECK(json_valid(value))
) STRICT;

CREATE TABLE services (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    working_directory TEXT NOT NULL,
    start_command TEXT NOT NULL,
    stop_command TEXT NOT NULL,
    url_mode TEXT NOT NULL CHECK(url_mode IN ('none', 'fixed', 'output', 'command')),
    urls TEXT NOT NULL CHECK(json_valid(urls) AND json_type(urls) = 'array'),
    url_command TEXT NOT NULL,
    url_pattern TEXT NOT NULL,
    use_proxy INTEGER NOT NULL DEFAULT 0 CHECK(use_proxy IN (0, 1))
) STRICT;

CREATE TABLE common_suites (
    harness TEXT PRIMARY KEY CHECK(harness IN ('pi', 'omp')),
    files TEXT NOT NULL
) STRICT;

INSERT INTO common_suites (harness, files) VALUES
    ('pi', json_object('suite.json', '{"name":"Pi Common","harness":"pi","bricks":["pi-model-cost"],"skills":[],"extensions":[],"prompts":[]}')),
    ('omp', json_object('suite.json', '{"name":"OMP Common","harness":"omp","bricks":["omp-model-cost"],"skills":[],"extensions":[]}'));

CREATE TABLE dock_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    style TEXT NOT NULL,
    position INTEGER NOT NULL
) STRICT;

CREATE TABLE docks (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    source_dock_id TEXT,
    group_id TEXT REFERENCES dock_groups(id),
    position INTEGER NOT NULL
) STRICT;

CREATE TABLE agent_tags (
    name TEXT PRIMARY KEY COLLATE NOCASE,
    color TEXT NOT NULL UNIQUE
) STRICT;

CREATE TABLE agent_tag_links (
    agent_id TEXT NOT NULL REFERENCES agents(agent_id),
    tag_name TEXT NOT NULL COLLATE NOCASE REFERENCES agent_tags(name),
    PRIMARY KEY (agent_id, tag_name)
) STRICT;

CREATE INDEX agent_tag_links_by_tag ON agent_tag_links(tag_name);

CREATE TABLE inner_agent_tags (
    name TEXT PRIMARY KEY COLLATE NOCASE,
    color TEXT NOT NULL UNIQUE
) STRICT;

CREATE TABLE inner_agent_tag_links (
    agent_id TEXT NOT NULL REFERENCES inner_agents(agent_id),
    tag_name TEXT NOT NULL COLLATE NOCASE REFERENCES inner_agent_tags(name),
    PRIMARY KEY (agent_id, tag_name)
) STRICT;

CREATE INDEX inner_agent_tag_links_by_tag ON inner_agent_tag_links(tag_name);

PRAGMA user_version = 13;
