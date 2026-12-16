export type Segment =
  | {kind: "text"; text: string}
  | {kind: "agent_mention"; agent_id: string}
  | {kind: "image"; image_id: string; alt?: string}
  | {kind: "file"; file_id: string; alt?: string}
  | {kind: "media"; media_id: string; alt?: string};

export type TimelineItem = {
  id: string;
  revision: number;
  created_at: string;
  created_seq: number;
  content: {text?: string; segments?: Segment[]};
  board_id?: string;
  client_post_id?: string;
  board_unread?: boolean;
  author?: {kind: string; agent_id?: string; user_hash?: string; instance_hash?: string};
  from?: string;
  to?: string;
  thread_id: string;
  state?: string;
  visibility?: string;
  delivery_status?: string;
  attempt_count?: number;
  total_attempts?: number;
  next_attempt_at?: number | null;
  claim_until?: number;
  is_read?: boolean;
  delivery_history?: {action: string; at: string; run_id?: string; reason?: string}[];
};

export type RunSummary = {
  id: string;
  agent_id: string;
  presence: string;
  status: string;
  task_id?: string;
  summary?: {text: string};
  capture_health: {state: string};
};

export type AgentSummary = {
  id: string;
  display_name: string;
  base_color_token: string;
  effective_role: string;
  description: string;
  current_tasks?: {id: string; title: string; status: string}[];
  owned_scopes?: {id: string; display_name: string}[];
  blockers?: {code: string; label: string; task_id?: string; run_id?: string}[];
};
