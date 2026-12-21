/// <reference types="vite/client" />
import type { TraceEntry, TraceRequest } from './trace';

// The Docker build has no simulator entry or dependency on the realm import.
export const simulated = import.meta.env.MODE === 'pages';
export type Message = TraceRequest & { from: string; to?: string; label: string; runId?: string };
type Simulator = {
  send: (message: Message) => Promise<TraceEntry>;
  admin: (path: string, method: string, body?: unknown) => Promise<unknown>;
  interact: (url: string) => Promise<void>;
};

export let simulator: Simulator;
export function attachSimulator(implementation: Simulator) {
  simulator = implementation;
}
