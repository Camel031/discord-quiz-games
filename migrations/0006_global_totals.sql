CREATE TABLE global_totals (
  user_id TEXT NOT NULL,
  game TEXT NOT NULL,
  points INTEGER NOT NULL,
  correct INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, game)
);
CREATE INDEX global_totals_board ON global_totals (game, points DESC, correct DESC, user_id);
INSERT INTO global_totals (user_id, game, points, correct, updated_at) SELECT user_id, game, SUM(points), SUM(correct), MAX(updated_at) FROM global_scores GROUP BY user_id, game;
INSERT INTO global_totals (user_id, game, points, correct, updated_at) SELECT user_id, 'all', SUM(points), SUM(correct), MAX(updated_at) FROM global_scores GROUP BY user_id;
