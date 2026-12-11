-- A player's activity (docs/reference/control-plane.md#players) looks events up by actor and by subject.

ALTER TABLE ov_telemetry_events ADD KEY idx_ov_telemetry_events_actor (actor, id);
ALTER TABLE ov_telemetry_events ADD KEY idx_ov_telemetry_events_subject (subject, id);
