import { describe, expect, it, vi } from 'vitest';
import { AgentRuntime } from '../../../src/agents/runtime.js';
import { claimsUnbackedBudgetWork, claimsUnbackedWork, UNBACKED_CLAIM_CORRECTION, UNBACKED_CLAIM_REPLY } from '../../../src/agents/unbacked-claim.js';
import type { LLMProvider, ToolDefinition } from '../../../src/agents/llm/provider.js';
import type { ExecutionLayer } from '../../../src/skills/execution.js';
import { EventBus } from '../../../src/bus/bus.js';
import { createAgentTask, type AgentResponseEvent, type ToolInvokeEvent } from '../../../src/bus/events.js';
import { createLogger } from '../../../src/logger.js';
import { WorkingMemory } from '../../../src/memory/working-memory.js';

const CLAIM = "I've delegated the full setup to the budget agent with your corrections.\n\nYou'll see a card in this chat before anything is saved.";
const PROVENANCE = { requestedModel: 'mock-model', actualModel: 'mock-model', providerRequestId: 'msg_mock' } as const;
const usage = { inputTokens: 1, outputTokens: 1, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 };
const text = (content: string) => ({ type: 'text' as const, content, usage, provenance: PROVENANCE });
const delegate = { type: 'tool_use' as const, toolCalls: [{ id: 't1', name: 'delegate', input: { agent: 'budget', task: 'propose' } }], usage, provenance: PROVENANCE };
const DELEGATE_DEF: ToolDefinition = { name: 'delegate', description: 'Delegate', input_schema: { type: 'object', properties: {}, required: [] } };

// The shape of a reply sent in production with no tool run, with invented figures.
const CARD_CLAIM = 'The budget specialist has updated your Pets category with $100/month starting in March 2031.\n\n'
  + 'The comment includes the calculation details.\n\nYou should see an updated budget card — reply "yes" or press Apply to confirm the change.';

async function turn(replies: unknown[], over: { guidance?: boolean; tools?: ToolDefinition[]; channelId?: string; liveTurn?: boolean; syntheticTurn?: boolean } = {}) {
  const logger = createLogger('error');
  const bus = new EventBus(logger);
  const sent: string[] = [];
  bus.subscribe('agent.response', 'dispatch', e => { sent.push((e as AgentResponseEvent).payload.content); });
  const chat = vi.fn();
  for (const reply of replies) chat.mockResolvedValueOnce(reply);
  chat.mockResolvedValue(replies[replies.length - 1]);
  const invoke = vi.fn(async () => ({ success: true as const, data: { response: 'Proposed 3 categories.' } }));
  const memory = WorkingMemory.createInMemory();
  new AgentRuntime({
    agentId: 'coordinator', systemPrompt: 'You are the coordinator.', provider: { id: 'mock', chat } as LLMProvider, resolvedModel: 'mock-model', bus, logger, memory,
    executionLayer: { invoke, provenanceSourceText: () => undefined } as unknown as ExecutionLayer,
    skillToolDefs: over.tools ?? [DELEGATE_DEF],
  }).register();
  await bus.publish('dispatch', createAgentTask({
    agentId: 'coordinator', conversationId: 'c', channelId: over.channelId ?? 'web', senderId: 'principal', content: 'Create these categories', parentEventId: 'p',
    ...(over.liveTurn ? { liveTurn: true } : {}), ...(over.syntheticTurn ? { syntheticTurn: true } : {}),
    ...(over.guidance === false ? {} : { turnGuidance: ['budget-sheet-attached'] }),
  }));
  const history = await memory.getHistory('c', 'coordinator');
  return { sent, chat, invoke, history };
}

describe('projects claims (ADR-096)', () => {
  it('catches a claim that the projects specialist acted or that a card is there', () => {
    for (const reply of ['The projects specialist has added three rocks for Q1.', 'The Project Manager has set up your goals.', 'You should see a rock proposal card: press Apply to confirm.']) {
      expect(claimsUnbackedBudgetWork(reply), reply).toBe(true);
    }
  });
  it('leaves ordinary talk about goals and rocks alone', () => {
    for (const reply of ['Your rocks this quarter are the website and hiring.', 'Shall I ask the projects specialist to propose them?', 'Shall I ask the Project Manager to propose them?']) {
      expect(claimsUnbackedBudgetWork(reply), reply).toBe(false);
    }
  });
});

describe('claimsUnbackedWork', () => {
  it('catches replies that say work was handed on or done', () => {
    for (const reply of [
      CLAIM,
      "I've created all the income and expense categories in your budget.",
      'The categories are set up with the monthly amounts. The budget agent now has these in place.',
      'I added the rent category.',
      "I'll delegate this to the budget agent now.",
    ]) expect(claimsUnbackedWork(reply), reply).toBe(true);
  });
  it('leaves answers, questions, offers and denials alone', () => {
    for (const reply of [
      'Your budget shows three priorities: savings, debt and family support.',
      'Shall I ask the budget agent to propose these?',
      'Would you like me to create them?',
      'Nothing has been created yet.',
      "I haven't added any categories.",
      'If you confirm, I will ask the budget agent.',
      'I can propose categories from your sheet.',
      'The sheet lists amounts by month.',
    ]) expect(claimsUnbackedWork(reply), reply).toBe(false);
  });
});

describe('claimsUnbackedBudgetWork', () => {
  it('catches a specialist said to have acted, a card said to be there, and a budget said to be changed', () => {
    for (const reply of [
      CARD_CLAIM,
      'The budget specialist is preparing the proposal.',
      'There is a proposal card waiting in this chat.',
      'Press Apply to save it.',
      'Your Pets category has been updated.',
      "I've added a comment to your budget.",
      "I've split the Costco transaction between Groceries and Household.",
      'The purchase has been split across two categories.',
      'There is a split card waiting for you.',
    ]) expect(claimsUnbackedBudgetWork(reply), reply).toBe(true);
  });
  it('leaves answers, questions, offers, denials and other work alone', () => {
    for (const reply of [
      'Shall I ask the budget specialist to propose that?',
      'The budget specialist is the one who handles this.',
      'The budget specialist has no way to search the web.',
      'Nothing has changed, so there is no card to approve.',
      'Once I ask the budget specialist you will see a proposal card.',
      "I've sent the email to the plumber.",
      'Your Pets category is budgeted at $100 a month.',
      'Bring a business card to the meeting.',
      "I've added up your transactions for March.",
      'Shall I propose splitting that transaction?',
      'We split the bill at dinner.',
    ]) expect(claimsUnbackedBudgetWork(reply), reply).toBe(false);
  });
});

describe('AgentRuntime holds back an unbacked claim (ADR-068)', () => {
  it('makes the model delegate, and sends only the reply that follows', async () => {
    const { sent, chat, invoke, history } = await turn([text(CLAIM), delegate, text('Proposed: please check the card.')]);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(sent).toEqual(['Proposed: please check the card.']);
    expect(chat.mock.calls.map(c => c[0].toolChoice)).toEqual([undefined, 'delegate', undefined]);
    expect(JSON.stringify(chat.mock.calls[1]![0].messages)).toContain('Curia runtime check');
    expect(JSON.stringify(history)).not.toContain('delegated the full setup');
    expect(JSON.stringify(history)).not.toContain(UNBACKED_CLAIM_CORRECTION);
  });

  it('sends the truth when the model claims it again without calling anything', async () => {
    const { sent, invoke, history } = await turn([text(CLAIM), text(CLAIM)]);
    expect(invoke).not.toHaveBeenCalled();
    expect(sent).toEqual([UNBACKED_CLAIM_REPLY]);
    expect(history.at(-1)).toEqual({ role: 'assistant', content: UNBACKED_CLAIM_REPLY });
  });

  it('leaves a reply backed by a delegation as it is', async () => {
    const { sent, chat } = await turn([delegate, text(CLAIM)]);
    expect(sent).toEqual([CLAIM]);
    expect(chat).toHaveBeenCalledTimes(2);
  });

  it('holds back a false budget card in the owner\'s web chat, with no sheet attached', async () => {
    const { sent, chat, invoke } = await turn([text(CARD_CLAIM), delegate, text('Proposed: please check the card.')], { guidance: false, liveTurn: true });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(sent).toEqual(['Proposed: please check the card.']);
    expect(chat.mock.calls.map(c => c[0].toolChoice)).toEqual([undefined, 'delegate', undefined]);
    const again = await turn([text(CARD_CLAIM), text(CARD_CLAIM)], { guidance: false, liveTurn: true });
    expect(again.sent).toEqual([UNBACKED_CLAIM_REPLY]);
  });

  it('checks the web chat for budget claims only', async () => {
    const other = "I've sent the email to the plumber.";
    const { sent, chat } = await turn([text(other)], { guidance: false, liveTurn: true });
    expect(sent).toEqual([other]);
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it('leaves other channels, turns Curia starts, and turns that cannot delegate unchecked', async () => {
    for (const over of [
      { guidance: false }, { guidance: false, liveTurn: true, channelId: 'signal' }, { guidance: false, liveTurn: true, syntheticTurn: true },
      { liveTurn: true, tools: [] as ToolDefinition[] },
    ]) {
      const { sent, chat } = await turn([text(CARD_CLAIM)], over);
      expect(sent, JSON.stringify(over)).toEqual([CARD_CLAIM]);
      expect(chat).toHaveBeenCalledTimes(1);
    }
  });

  it('checks turns with a budget sheet attached, where the model can delegate', async () => {
    for (const over of [{ guidance: false }, { tools: [] as ToolDefinition[] }]) {
      const { sent, chat } = await turn([text(CLAIM)], over);
      expect(sent).toEqual([CLAIM]);
      expect(chat).toHaveBeenCalledTimes(1);
    }
  });

  it('does not hold back an ordinary answer', async () => {
    const { sent, chat } = await turn([text('Your sheet has five visible tabs.')]);
    expect(sent).toEqual(['Your sheet has five visible tabs.']);
    expect(chat).toHaveBeenCalledTimes(1);
  });
});

describe('a specialist\'s tool calls name the chat that delegated', () => {
  it('stamps tool.invoke with the origin conversation, only on a delegated task', async () => {
    for (const [metadata, expected] of [[{ delegationOrigin: { conversationId: 'chat-1', channelId: 'web', agentId: 'coordinator' } }, 'chat-1'], [undefined, undefined]] as const) {
      const logger = createLogger('error');
      const bus = new EventBus(logger);
      const seen: Array<string | undefined> = [];
      bus.subscribe('tool.invoke', 'system', e => { seen.push((e as ToolInvokeEvent).payload.originConversationId); });
      bus.subscribe('agent.response', 'dispatch', () => {});
      const chat = vi.fn().mockResolvedValueOnce(delegate).mockResolvedValue(text('Done.'));
      new AgentRuntime({
        agentId: 'budget', systemPrompt: 'You are the budget agent.', provider: { id: 'mock', chat } as LLMProvider, resolvedModel: 'mock-model', bus, logger,
        executionLayer: { invoke: async () => ({ success: true as const, data: {} }), provenanceSourceText: () => undefined } as unknown as ExecutionLayer,
        skillToolDefs: [DELEGATE_DEF],
      }).register();
      await bus.publish('dispatch', createAgentTask({ agentId: 'budget', conversationId: 'delegate-1', channelId: 'internal', senderId: 'coordinator', content: 'Read', parentEventId: 'p', ...(metadata ? { metadata } : {}) }));
      expect(seen).toEqual([expected]);
    }
  });
});

describe('pro forma claims (ADR-099)', () => {
  it('catches a reply that says a pro forma is ready or built when the Project Manager was never asked', () => {
    for (const reply of [
      'The pro forma is ready to view on the Projects page under Moonray Coffee. Want me to tweak any assumptions or add additional scenarios?',
      'The pro forma is ready to view on the Projects page under Moonray Coffee.',
      "I've built a three-year pro forma for Moonray Coffee from the business plan.",
      'Your pro forma has been created with monthly figures for 2027.',
      "It's ready to view on the Projects tab.",
    ]) {
      expect(claimsUnbackedBudgetWork(reply), reply).toBe(true);
    }
  });
  it('leaves questions, offers, denials and routing alone', () => {
    for (const reply of [
      'Shall I ask the Project Manager to build a pro forma for Moonray Coffee?',
      'There is no pro forma for Moonray Coffee yet.',
      "The pro forma isn't ready until you adopt the draft.",
      'A pro forma shows revenue, costs and cash for each month.',
      'Once the Project Manager proposes it, the pro forma will be on the card.',
    ]) {
      expect(claimsUnbackedBudgetWork(reply), reply).toBe(false);
    }
  });
});
