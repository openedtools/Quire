-- Continue recording (the owner's request, 2026-12-01): each part added to a finished meeting,
-- where it starts on the meeting's timeline and when it was recorded. The first part has no row.
CREATE TABLE IF NOT EXISTS meeting_parts (
    meeting_id TEXT NOT NULL,
    part INTEGER NOT NULL,
    -- Seconds from the start of the meeting's transcript and audio
    offset_s REAL NOT NULL,
    started_at TEXT NOT NULL,
    PRIMARY KEY (meeting_id, part),
    FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE
);
