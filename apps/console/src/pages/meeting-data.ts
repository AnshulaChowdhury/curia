// Data access for a business's weekly meeting: the owner-only routes in src/channels/http/routes/ventures-meetings.ts
// (ADR-090). Pages never fetch directly. Notes are text the owner wrote: React renders them as plain text, never as HTML.
import { apiFetch } from '../api.js';
import { ventureCaller, type VentureLoad } from './venture-data.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export type Segment = 'checkin' | 'scorecard' | 'rocks' | 'headlines' | 'todos' | 'issues' | 'wrapup';
/** The parts of the meeting, in the order they are taken, with what each is for. */
export const SEGMENTS: Array<{ key: Segment; label: string; prompt: string }> = [
  { key: 'checkin', label: 'Check-in', prompt: 'Start with the good news: something that went well this week, at work or outside it.' },
  { key: 'scorecard', label: 'Scorecard', prompt: 'Look at each number. Anything off track becomes an issue, not a discussion.' },
  { key: 'rocks', label: 'Rocks', prompt: 'For each rock: on track or off track? An off-track rock becomes an issue.' },
  { key: 'headlines', label: 'Headlines', prompt: 'Anything customers, partners or the team said that the others should hear.' },
  { key: 'todos', label: 'To-dos', prompt: 'Were last week\'s to-dos done? Done or not done, no discussion.' },
  { key: 'issues', label: 'Issues', prompt: 'Take the issues in order, top first: identify, discuss, solve. Make a to-do for each decision.' },
  { key: 'wrapup', label: 'Wrap-up', prompt: 'Recap the new to-dos and anything to pass on, then rate the meeting from 1 to 10.' },
];

export interface MeetingSnapshot {
  week: string;
  scorecard: Array<{ name: string; unit: string; currency: string | null; direction: string; target: number | null; targetHigh: number | null; value: number | null; previous: number | null; onTrack: boolean | null }>;
  rocks: { quarterStart: string; items: Array<{ title: string; owner: string; status: string; isCompanyRock: boolean; tasksDone: number; tasksTotal: number }> };
  todos: { done: number; total: number; rate: number | null };
  issues: { solved: string[]; raised: number; openShortTerm: number; openLongTerm: number };
}

export interface Meeting {
  id: string; nodeId: string; kind: 'weekly'; status: 'open' | 'closed'; heldOn: string; startedAt: string; closedAt: string | null;
  notes: Partial<Record<Segment, string>>; rating: number | null; snapshot: MeetingSnapshot | null;
}
export interface MeetingList { open: Meeting | null; recent: Meeting[] }

export function createMeetingClient(f: Fetcher = apiFetch) {
  const { call, load } = ventureCaller(f);
  const node = (id: string) => `/api/ventures/nodes/${encodeURIComponent(id)}`;
  const meeting = (id: string) => `/api/ventures/meetings/${encodeURIComponent(id)}`;
  return {
    loadMeetings: (nodeId: string) => load<MeetingList>('the meetings', () => call<MeetingList>(`${node(nodeId)}/meetings`)),
    async startMeeting(nodeId: string): Promise<Meeting> {
      return (await call<{ meeting: Meeting }>(`${node(nodeId)}/meetings`, 'POST')).meeting;
    },
    async saveNotes(id: string, notes: Partial<Record<Segment, string>>): Promise<Meeting> {
      return (await call<{ meeting: Meeting }>(meeting(id), 'PATCH', { notes })).meeting;
    },
    async closeMeeting(id: string, rating: number): Promise<Meeting> {
      return (await call<{ meeting: Meeting }>(`${meeting(id)}/close`, 'POST', { rating })).meeting;
    },
    async discardMeeting(id: string): Promise<void> {
      await call(meeting(id), 'DELETE');
    },
  };
}

export type MeetingClient = ReturnType<typeof createMeetingClient>;
export const meetingClient: MeetingClient = createMeetingClient();
export type { VentureLoad };
