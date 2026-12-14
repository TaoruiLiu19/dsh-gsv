import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const inject = ['agents', 'connection', 'llm', 'attachments'];
const providerId = 'narration-fixture';
const text = message => message?.content.filter(block => block.type === 'text').map(block => block.text).join('') ?? '';

async function markWithLocalModel(message) {
  const { chapters } = JSON.parse(text(message));
  const runtime = pathToFileURL(process.env.DSH_GSV_TEST_LOCAL_NOVEL_LLAMA);
  const { getLlama, LlamaChatSession } = await import(runtime.href);
  const llama = await getLlama({ gpu: false, build: 'never' });
  const model = await llama.loadModel({ modelPath: process.env.DSH_GSV_TEST_LOCAL_NOVEL_MODEL, gpuLayers: 0 });
  const markings = [];
  try {
    for (const { source, quotes } of chapters) {
      const quoteCount = quotes?.length ?? [...source.matchAll(/“[^”]*”/gu)].length;
      const grammar = await llama.createGrammarForJsonSchema({ type: 'array', minItems: quoteCount, maxItems: quoteCount,
        items: { type: 'string', minLength: 1, maxLength: 12 } });
      const context = await model.createContext({ contextSize: 1024, threads: 6 });
      try {
        const session = new LlamaChatSession({ contextSequence: context.getSequence(),
          systemPrompt: '按引号出现顺序填写说话人姓名数组。若输入是编号引语，则每个编号只填一名说话人。参考引语两边的提示语及已核对的说话人。'
            + '示例：阿青问：“到了吗？”小林说：“到了。”输出：["阿青","小林"]。' });
        const input = quotes ? quotes.map(({ before, text, after, role }, index) =>
          `${index + 1}. 前文：${before ?? ''}\n引语：${text}\n后文：${after ?? ''}${role ? '\n已核对的说话人：' + role : ''}`).join('\n') : source;
        const answer = await session.prompt('原文：' + input, { grammar, temperature: 0, maxTokens: 70 });
        markings.push({ quoteRoles: JSON.parse(answer) });
      } finally { await context.dispose(); }
    }
    return markings;
  } finally { await model.dispose(); await llama.dispose(); }
}

export function apply(ctx) {
  const scenarios = new Map();
  const model = { provider: providerId, id: providerId, name: providerId };
  ctx.llm.registerAdapter([providerId], {
    providerInfo: () => ({ id: providerId, name: providerId }),
    resolveModel: () => Promise.resolve(model),
    listModels: () => Promise.resolve([model]),
    providerRetryPolicy() {},
    imageRequestPricing() {},
    prepareCall: async () => ({ model, stream }),
  });

  async function* stream(options) {
    const prompts = options.messages.filter(message => message.role === 'user').map(text);
    const scenario = [...scenarios.values()].find(value => prompts.some(prompt => prompt.includes(value.prompt)));
    if (!scenario) throw new Error('The agent did not receive the raw novel message ' + JSON.stringify(prompts.map(prompt => prompt.slice(0, 160))));
    scenario.exposed = options.tools.map(tool => tool.name);
    const latest = options.messages.at(-1);
    const index = scenario.calls++;
    const publish = scenario.publishId && index === 0;
    const voiceList = scenario.listProvider && index === 0;
    const automatic = scenario.settings?.autoRoles === true;
    const discover = automatic && scenario.sourceOptions?.discoverSpeakers === true;
    const readsSource = scenario.attachments && (!automatic || discover);
    const readsStatus = scenario.from && !automatic && !readsSource;
    const source = readsSource && index === 0;
    const info = readsStatus && index === 0;
    const render = !scenario.listProvider && !scenario.publishId && !scenario.sourceOnly
      && index === (readsSource || readsStatus ? 1 : 0);
    if (publish || voiceList || source || info || render) {
      const id = randomUUID();
      const name = publish ? 'tts_narration_publish' : voiceList ? 'tts_list_voices' : source ? 'tts_narration_book_source' : info ? 'tts_narration_status'
        : scenario.chapters || (automatic && scenario.attachments) ? 'tts_narrate_book' : 'tts_narrate';
      const passage = scenario.turns || scenario.quoteRoles || scenario.chapters || automatic ? {
        chapters: !source && scenario.localMarking ? await markWithLocalModel(latest) : scenario.chapters,
        knownRoles: scenario.sourceOptions?.knownRoles,
        turns: scenario.turns, quoteRoles: scenario.quoteRoles,
        sourceStart: scenario.sourceStart, sourceEnd: scenario.sourceEnd,
        sourceMessageId: scenario.useMessageId ? scenario.userMessageId : undefined,
        source: automatic && !scenario.sourceStart && !scenario.attachments ? scenario.prompt.split('\n\n').at(-1) : undefined }
        : { source: scenario.prompt.split('\n\n').at(-1), script: scenario.script };
      const confirmedNames = render && discover ? JSON.parse(text(latest)).speakerScan.candidates.map(({ name }) => name) : undefined;
      const discoveredCast = confirmedNames && scenario.discoveredVoices
        ? Object.fromEntries(scenario.discoveredVoices.map((voice, index) => [confirmedNames[index], voice])) : undefined;
      const args = JSON.stringify(publish ? { id: scenario.publishId } : voiceList ? { provider: scenario.listProvider } : info ? { id: scenario.from } : {
        ...(source ? scenario.sourceOptions : passage), ...(source ? {} : scenario.settings),
        ...(confirmedNames ? { knownRoles: confirmedNames } : {}),
        ...(discoveredCast ? { cast: { ...scenario.settings.cast, ...discoveredCast } } : {}),
        sourceMessageId: source || scenario.attachments || scenario.useMessageId ? scenario.userMessageId : undefined,
        attachment: !source && scenario.attachments ? true : undefined,
        from: scenario.from, nextChapter: !source && !scenario.chapters && !automatic ? Boolean(scenario.from) : undefined,
      });
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args };
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    const reply = text(latest);
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text: reply };
    yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }

  ctx.connection.fetch.register({
    path: '/api/gsv-test/narrate', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      const input = await request.json();
      const scenario = { ...input, calls: 0, userMessageId: randomUUID() };
      scenarios.set(input.prompt, scenario);
      const handle = await ctx.agents.create({
        sessionId: randomUUID(), meta: { cwd: process.cwd() },
        agentOptions: { provider: providerId, model: providerId },
      });
      try {
        const files = [];
        for (const file of input.attachments ?? []) {
          const data = file.base64 ? Buffer.from(file.base64, 'base64') : Buffer.from(file.text, 'utf8');
          files.push({ type: 'file', attachment: await ctx.attachments.saveFile({ name: file.name, data }) });
        }
        handle.agent.followup({
          id: scenario.userMessageId, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: input.prompt }, ...files],
        });
        await handle.agent.whenIdle();
        const events = handle.agent.session.snapshotEvents();
        const tools = events.filter(event => event.type === 'tool/result').map(event => event.data);
        return Response.json({ tools, exposed: scenario.exposed,
          turns: events.filter(event => event.type === 'turn/end').map(event => event.data.reason) });
      } finally {
        scenarios.delete(input.prompt);
        await handle.dispose();
      }
    },
  });
}
