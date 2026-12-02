// Data access for a business's weekly meeting: the owner-only routes in src/channels/http/routes/ventures-meetings.ts
// (ADR-090). Pages never fetch directly. Notes are text the owner wrote: React renders them as plain text, never as HTML.
import { apiFetch } from '../api.js';
import { ventureCaller, type VentureLoad } from './venture-data.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export type MeetingKind = 'weekly' | 'quarterly' | 'annual';
export const KIND_LABEL: Record<MeetingKind, string> = { weekly: 'Weekly meeting', quarterly: 'Quarterly planning', annual: 'Yearly planning' };
export type Segment = 'checkin' | 'scorecard' | 'rocks' | 'headlines' | 'todos' | 'issues' | 'wrapup' | 'review' | 'health' | 'vision' | 'next';
interface Part { key: Segment; label: string; prompt: string }
const part = (key: Segment, label: string, prompt: string): Part => ({ key, label, prompt });
const CHECKIN = part('checkin', 'Check-in', 'Start with the good news: something that went well, at work or outside it.');
const ISSUES = part('issues', 'Issues', 'Take the issues in order, top first: identify, discuss, solve. Make a to-do for each decision.');
/** The parts of each kind of meeting, in the order they are taken, with what each is for. */
export const SEGMENTS_BY_KIND: Record<MeetingKind, Part[]> = {
  weekly: [
    CHECKIN,
    part('scorecard', 'Scorecard', 'Look at each number. Anything off track becomes an issue, not a discussion.'),
    part('rocks', 'Rocks', 'For each rock: on track or off track? An off-track rock becomes an issue.'),
    part('headlines', 'Headlines', 'Anything customers, partners or the team said that the others should hear.'),
    part('todos', 'To-dos', 'Were last week\'s to-dos done? Done or not done, no discussion.'),
    ISSUES,
    part('wrapup', 'Wrap-up', 'Recap the new to-dos and anything to pass on, then rate the meeting from 1 to 10.'),
  ],
  quarterly: [
    CHECKIN,
    part('review', 'Review the quarter', 'For each rock: done, or not? Carry on into the next quarter, or let it go.'),
    part('health', 'Health check', 'Rate each part of the business from 1 (weak) to 5 (strong). Be honest: this is for you.'),
    part('vision', 'Vision', 'Is the vision still right? Revise it on the Vision tab and adopt the draft.'),
    part('next', 'Next quarter', 'Set the next quarter\'s rocks: few, clear, and each with an owner.'),
    ISSUES,
    part('wrapup', 'Wrap-up', 'Recap what was decided, then rate the meeting from 1 to 10.'),
  ],
  annual: [
    CHECKIN,
    part('review', 'Review the year', 'For each goal and rock: done, missed, or not? Carry on what still matters.'),
    part('health', 'Health check', 'Rate each part of the business from 1 (weak) to 5 (strong). Be honest: this is for you.'),
    part('vision', 'Vision', 'Is the vision still right? Revise it on the Vision tab and adopt the draft.'),
    part('next', 'Next year', 'Set the goals for the year ahead, then the next quarter\'s rocks.'),
    ISSUES,
    part('wrapup', 'Wrap-up', 'Recap what was decided, then rate the meeting from 1 to 10.'),
  ],
};
/** Kept for the weekly meeting's own callers. */
export const SEGMENTS = SEGMENTS_BY_KIND.weekly;

export type HealthComponent = 'vision' | 'people' | 'data' | 'issues' | 'process' | 'traction';
export const HEALTH: Array<{ key: HealthComponent; label: string; prompt: string }> = [
  { key: 'vision', label: 'Vision', prompt: 'Everyone knows where the business is going, and why.' },
  { key: 'people', label: 'People', prompt: 'The right people are in the right roles and know what is expected.' },
  { key: 'data', label: 'Data', prompt: 'We know our numbers and look at them every week.' },
  { key: 'issues', label: 'Issues', prompt: 'Problems are named, ranked and solved for good.' },
  { key: 'process', label: 'Process', prompt: 'Our key ways of working are written down and followed.' },
  { key: 'traction', label: 'Traction', prompt: 'We set priorities and do what we said we would.' },
];
export type Health = Partial<Record<HealthComponent, number>>;

export interface ScorecardLine {
  name: string; unit: string; currency: string | null; direction: string; target: number | null; targetHigh: number | null; value: number | null; previous: number | null; onTrack: boolean | null;
}
export interface IssueCounts { solved: string[]; raised: number; openShortTerm: number; openLongTerm: number }

export interface MeetingSnapshot {
  week: string;
  scorecard: ScorecardLine[];
  rocks: { quarterStart: string; items: Array<{ title: string; owner: string; status: string; isCompanyRock: boolean; tasksDone: number; tasksTotal: number }> };
  todos: { done: number; total: number; rate: number | null };
  issues: IssueCounts;
}

export interface PlanningSnapshot {
  kind: 'quarterly' | 'annual';
  reviewed: { start: string; end: string };
  next: { start: string; end: string };
  rocks: Array<{ title: string; owner: string; status: string; isCompanyRock: boolean; tasksDone: number; tasksTotal: number; carried: boolean }>;
  nextRocks: Array<{ title: string; owner: string; isCompanyRock: boolean; carried: boolean }>;
  goals: null | {
    fiscalYear: { start: string; end: string };
    reviewed: Array<{ title: string; owner: string; status: string; targetDate: string }>;
    next: Array<{ title: string; owner: string; targetDate: string }>;
  };
  scorecard: ScorecardLine[];
  health: Record<HealthComponent, number>;
  vision: { version: number | null; adoptedAt: string | null; hasDraft: boolean };
  issues: IssueCounts;
}

export interface Meeting {
  id: string; nodeId: string; kind: MeetingKind; status: 'open' | 'closed'; heldOn: string; startedAt: string; closedAt: string | null;
  quarterStart: string | null;
  notes: Partial<Record<Segment, string>>; health: Health; rating: number | null; snapshot: MeetingSnapshot | PlanningSnapshot | null;
}
export interface MeetingList { open: Meeting[]; recent: Meeting[] }

/** A planning meeting's snapshot, as against a weekly one's. */
export const isPlanning = (s: MeetingSnapshot | PlanningSnapshot): s is PlanningSnapshot => 'reviewed' in s;

export function createMeetingClient(f: Fetcher = apiFetch) {
  const { call, load } = ventureCaller(f);
  const node = (id: string) => `/api/ventures/nodes/${encodeURIComponent(id)}`;
  const meeting = (id: string) => `/api/ventures/meetings/${encodeURIComponent(id)}`;
  return {
    loadMeetings: (nodeId: string) => load<MeetingList>('the meetings', () => call<MeetingList>(`${node(nodeId)}/meetings`)),
    async startMeeting(nodeId: string, kind: MeetingKind = 'weekly', reviewQuarter?: string): Promise<Meeting> {
      return (await call<{ meeting: Meeting }>(`${node(nodeId)}/meetings`, 'POST', { kind, ...(reviewQuarter ? { reviewQuarter } : {}) })).meeting;
    },
    /** Keep notes for some parts, and ratings for some parts of the business (null clears one). */
    async saveNotes(id: string, notes: Partial<Record<Segment, string>> | undefined, health?: Partial<Record<HealthComponent, number | null>>): Promise<Meeting> {
      return (await call<{ meeting: Meeting }>(meeting(id), 'PATCH', { ...(notes ? { notes } : {}), ...(health ? { health } : {}) })).meeting;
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
