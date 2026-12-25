-- User Bug Reports & Product Feedback table for CodeDeck Operations
CREATE TABLE IF NOT EXISTS plaza_feedback (
    id TEXT PRIMARY KEY,
    ticket_code TEXT UNIQUE NOT NULL,
    category TEXT NOT NULL CHECK(category IN ('bug', 'feature', 'question')),
    description TEXT NOT NULL,
    contact TEXT NOT NULL DEFAULT '',
    app_version TEXT NOT NULL DEFAULT '',
    os_info TEXT NOT NULL DEFAULT '',
    current_page TEXT NOT NULL DEFAULT '',
    user_id INTEGER,
    username TEXT NOT NULL DEFAULT '',
    user_email TEXT NOT NULL DEFAULT '',
    diagnostics_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'in_progress', 'resolved', 'closed')),
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_plaza_feedback_status_created ON plaza_feedback(status, created_at DESC);
