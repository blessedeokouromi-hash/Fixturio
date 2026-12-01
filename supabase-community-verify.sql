-- Community slip verification (Dec 1 2026): marks slips whose booking code was
-- verified on its bookmaker through the bet-code service before posting.
-- Run this once in the Supabase SQL editor.
ALTER TABLE community_posts ADD COLUMN IF NOT EXISTS ver boolean NOT NULL DEFAULT false;
