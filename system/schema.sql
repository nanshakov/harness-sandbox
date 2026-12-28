CREATE TABLE IF NOT EXISTS users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), login text NOT NULL, login_key text NOT NULL UNIQUE,
 password_hash text NOT NULL, role text NOT NULL CHECK (role IN ('admin','user')),
 disabled boolean NOT NULL DEFAULT false, must_change boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(), last_login timestamptz
);
CREATE TABLE IF NOT EXISTS sessions (
 token text PRIMARY KEY, user_id uuid REFERENCES users NOT NULL, csrf text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), seen timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS by_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS releases (
 id serial PRIMARY KEY, manifest jsonb NOT NULL, title text NOT NULL, status text NOT NULL DEFAULT 'draft'
 CHECK(status IN ('draft','active','previous','blocked')), created_at timestamptz DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS published ON releases(status) WHERE status='active';
CREATE TABLE IF NOT EXISTS projects (
 key text PRIMARY KEY CHECK(key ~ '^p-[a-f0-9]{24}$'), owner_id uuid UNIQUE NOT NULL REFERENCES users,
 status text NOT NULL DEFAULT 'new', tools text[] NOT NULL, desired integer NOT NULL REFERENCES releases,
 applied integer REFERENCES releases, last_active timestamptz DEFAULT now(), error text, deadline timestamptz
);
CREATE TABLE IF NOT EXISTS operations (
 id uuid PRIMARY KEY, actor uuid REFERENCES users, project text REFERENCES projects, kind text NOT NULL,
 status text NOT NULL, started timestamptz DEFAULT now(), finished timestamptz, reason text
);
CREATE TABLE IF NOT EXISTS audit_events (
 id bigserial PRIMARY KEY, actor uuid REFERENCES users, action text NOT NULL, object text,
 at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS skill_versions (
 id uuid PRIMARY KEY, name text NOT NULL, version text NOT NULL, description text NOT NULL, files jsonb NOT NULL,
 body text NOT NULL, status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','active','revoked')),
 created_at timestamptz DEFAULT now(), UNIQUE(name,version)
);
CREATE UNIQUE INDEX IF NOT EXISTS current_skill ON skill_versions(name) WHERE status='active';
GRANT USAGE ON SCHEMA public TO harness_panel;
GRANT SELECT, INSERT, UPDATE, DELETE ON users,sessions,releases,projects,operations,skill_versions TO harness_panel;
GRANT SELECT, INSERT ON audit_events TO harness_panel;
CREATE TABLE IF NOT EXISTS llm_providers (
 id text PRIMARY KEY, name text NOT NULL, url text NOT NULL UNIQUE, credential text,
 slots integer NOT NULL CHECK(slots>0), timeout_s integer NOT NULL CHECK(timeout_s>0),
 enabled boolean NOT NULL DEFAULT true, version integer NOT NULL DEFAULT 1,
 checked_at timestamptz, healthy boolean
);
CREATE TABLE IF NOT EXISTS llm_models (
 id text PRIMARY KEY, provider text NOT NULL REFERENCES llm_providers, remote_id text NOT NULL,
 context_tokens integer NOT NULL, output_tokens integer NOT NULL CHECK(output_tokens>0 AND output_tokens<context_tokens),
 enabled boolean NOT NULL DEFAULT true, stream_usage boolean NOT NULL DEFAULT true,
 completion_limit boolean NOT NULL DEFAULT false, version integer NOT NULL DEFAULT 1,
 UNIQUE(provider,remote_id)
);
CREATE TABLE IF NOT EXISTS llm_access (
 owner uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
 allowed text[] NOT NULL, preferred text NOT NULL REFERENCES llm_models,
 allow_external boolean NOT NULL DEFAULT false, CHECK(preferred=ANY(allowed))
);
CREATE TABLE IF NOT EXISTS llm_choices (
 owner uuid NOT NULL REFERENCES users ON DELETE CASCADE, workspace text NOT NULL, chat text NOT NULL,
 model text NOT NULL REFERENCES llm_models, PRIMARY KEY(owner,workspace,chat)
);
CREATE TABLE IF NOT EXISTS llm_usage (
 day date NOT NULL DEFAULT CURRENT_DATE, owner uuid NOT NULL REFERENCES users,
 model text NOT NULL REFERENCES llm_models, requests bigint DEFAULT 0, failures bigint DEFAULT 0,
 unreported bigint DEFAULT 0, input_tokens bigint DEFAULT 0, output_tokens bigint DEFAULT 0, total_tokens bigint DEFAULT 0,
 PRIMARY KEY(day,owner,model)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON llm_providers,llm_models,llm_access,llm_choices,llm_usage TO harness_panel;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO harness_panel;
