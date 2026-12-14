-- CodeDeck Dynamic Plaza Schema (Cloudflare D1)
-- Supports Skills, Roles/Subagents, MCP Servers, Rules, Ratings/Reviews,
-- Cloud Favorites, Community Submissions with Moderation Queue, and Non-Sensitive Asset Manifest Sync.

CREATE TABLE IF NOT EXISTS plaza_items (
    id TEXT PRIMARY KEY,
    slug TEXT UNIQUE NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('skill', 'role', 'mcp', 'rule')),
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    description_md TEXT NOT NULL DEFAULT '',
    author_id INTEGER,
    author_name TEXT NOT NULL,
    source_type TEXT NOT NULL CHECK(source_type IN ('seeded', 'community', 'official')),
    source_url TEXT NOT NULL DEFAULT '',
    r2_bundle_key TEXT,
    sha256 TEXT,
    security_verdict TEXT NOT NULL DEFAULT 'safe',
    security_score INTEGER NOT NULL DEFAULT 100,
    status TEXT NOT NULL DEFAULT 'approved' CHECK(status IN ('pending', 'approved', 'rejected')),
    install_count INTEGER NOT NULL DEFAULT 0,
    like_count INTEGER NOT NULL DEFAULT 0,
    avg_rating REAL NOT NULL DEFAULT 5.0,
    rating_count INTEGER NOT NULL DEFAULT 0,
    tags_json TEXT NOT NULL DEFAULT '[]',
    compat_agents_json TEXT NOT NULL DEFAULT '[]',
    install_spec_json TEXT NOT NULL DEFAULT '{}',
    featured INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_plaza_items_status_kind ON plaza_items(status, kind, featured DESC, install_count DESC);

CREATE TABLE IF NOT EXISTS plaza_likes (
    user_id INTEGER NOT NULL,
    item_slug TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, item_slug)
);

CREATE TABLE IF NOT EXISTS plaza_reviews (
    id TEXT PRIMARY KEY,
    item_slug TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    username TEXT NOT NULL,
    rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
    comment TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_plaza_reviews_slug ON plaza_reviews(item_slug, created_at DESC);

CREATE TABLE IF NOT EXISTS plaza_favorites (
    user_id INTEGER NOT NULL,
    item_slug TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, item_slug)
);

-- Non-sensitive cross-device manifest sync (installed slugs, routing presets, rules — NEVER plaintext API keys or conversations)
CREATE TABLE IF NOT EXISTS user_asset_manifests (
    user_id INTEGER PRIMARY KEY,
    device_id TEXT NOT NULL,
    manifest_json TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
