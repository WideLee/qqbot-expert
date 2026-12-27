import type { LlmCompletionRequest, LlmCompletionResponse, LlmProvider } from './types.js';

export class MockLlmProvider implements LlmProvider {
  public readonly isMock = true;

  public async complete(req: LlmCompletionRequest): Promise<LlmCompletionResponse> {
    const start = Date.now();
    const lines = req.userPrompt
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const topicLines = lines.slice(0, 4).map((l) => l.replace(/^[-*•\d.]+\s*/, ''));
    const headline = topicLines.length > 0 ? '群内讨论聚焦核心进度与方案对齐' : '今日群聊轻度互动汇总';

    const content = JSON.stringify({
      title: headline,
      tldr: `本轮共汇总 ${lines.length} 条关键群消息，大家围绕关键目标完成了信息同步并明确了下一步行动项。`,
      highlights:
        topicLines.length > 0
          ? topicLines.slice(0, 3).map((item, idx) => `要点 ${idx + 1}：${item.slice(0, 38)}`)
          : ['暂无高密度讨论主题，保持群内常规交流'],
      actionItems: ['确认负责同学与完成时间', '下次定时汇总前补充阶段性进展'],
      mood: '积极协作',
    });

    const promptTokens = Math.max(40, Math.ceil((req.systemPrompt.length + req.userPrompt.length) / 2.2));
    const completionTokens = Math.max(35, Math.ceil(content.length / 2.2));

    return {
      content,
      model: req.model || 'mock-summary-v1',
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      latencyMs: Math.max(12, Date.now() - start + 18),
      provider: 'mock',
    };
  }
}

export class OpenAiCompatibleLlmProvider implements LlmProvider {
  public readonly isMock = false;
  private readonly fallback = new MockLlmProvider();

  public async complete(req: LlmCompletionRequest): Promise<LlmCompletionResponse> {
    if (!req.apiKey || !req.apiBaseUrl) {
      return this.fallback.complete(req);
    }

    const baseUrl = req.apiBaseUrl.replace(/\/+$/, '');
    const endpoint = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
    const model = req.model || 'deepseek-chat';
    const start = Date.now();

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${req.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: req.temperature ?? 0.3,
        messages: [
          { role: 'system', content: req.systemPrompt },
          { role: 'user', content: req.userPrompt },
        ],
      }),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`LLM 请求失败 (${response.status}): ${errText.slice(0, 180)}`);
    }

    const json = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      model?: string;
    };

    const content = json.choices?.[0]?.message?.content ?? '';
    const promptTokens = json.usage?.prompt_tokens ?? Math.ceil((req.systemPrompt.length + req.userPrompt.length) / 2.2);
    const completionTokens = json.usage?.completion_tokens ?? Math.ceil(content.length / 2.2);
    const totalTokens = json.usage?.total_tokens ?? promptTokens + completionTokens;

    return {
      content,
      model: json.model ?? model,
      promptTokens,
      completionTokens,
      totalTokens,
      latencyMs: Date.now() - start,
      provider: 'openai-compatible',
    };
  }
}
