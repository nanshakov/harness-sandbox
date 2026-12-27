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
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO harness_panel;
