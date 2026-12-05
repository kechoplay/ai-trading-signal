import { config } from '../../../config/trading';
import {
  LlmTransport, LlmCompletionParams, LlmCompletionResult, SubscriptionRateLimit, TokenUsage,
} from './LlmTransport';

/**
 * Đường xác thực bằng SUBSCRIPTION Claude (Pro/Max) qua Claude Agent SDK
 * (`@anthropic-ai/claude-agent-sdk`), xác thực bằng CLAUDE_CODE_OAUTH_TOKEN sinh từ
 * lệnh `claude setup-token`. KHÔNG dùng CLAUDE_API_KEY, không tính phí theo token —
 * tiêu quota subscription (giới hạn cửa sổ 5h + trần tuần).
 *
 * Agent SDK vốn là agent harness (có tool Read/Write/Bash…). Ở đây ta chỉ cần MỘT
 * completion văn bản duy nhất, nên tắt hết tool + maxTurns=1 + system prompt custom
 * để nó hành xử như single-shot — giữ nguyên prompt & parser của ClaudeAnalystService.
 *
 * Import ĐỘNG qua biến specifier để:
 *  - tsc không hard-fail khi package chưa cài (chỉ cần khi chạy AI_AUTH_MODE=subscription);
 *  - đường API key vẫn build/chạy bình thường nếu không dùng subscription.
 */
const AGENT_SDK = '@anthropic-ai/claude-agent-sdk';

// Built-in tool của Claude Code — chặn hết để chắc chắn không có side effect (đọc/ghi
// file, chạy bash…). Ta chỉ cần văn bản phân tích.
const BLOCKED_TOOLS = [
  'Bash', 'Read', 'Write', 'Edit', 'MultiEdit', 'Glob', 'Grep',
  'WebFetch', 'WebSearch', 'Task', 'TodoWrite', 'NotebookEdit',
];
// Chỉ mở khi params.webSearch (chatbot phân tích độc lập) — chỉ đọc web, không side effect.
const WEB_TOOLS = ['WebSearch', 'WebFetch'];

export class ClaudeSubscriptionTransport implements LlmTransport {
  readonly name = 'claude-subscription';

  async complete(params: LlmCompletionParams): Promise<LlmCompletionResult> {
    const token = config.claude.oauthToken || process.env.CLAUDE_CODE_OAUTH_TOKEN;
    if (!token) {
      throw new Error(
        'CLAUDE_CODE_OAUTH_TOKEN chưa được cấu hình. Chạy `claude setup-token` để sinh token subscription.',
      );
    }

    // Biến specifier → TypeScript không kiểm tra module tồn tại lúc compile.
    let sdk: any;
    try {
      sdk = await import(AGENT_SDK);
    } catch {
      throw new Error(
        `Chưa cài '${AGENT_SDK}'. Chạy: npm install ${AGENT_SDK} (bắt buộc cho AI_AUTH_MODE=subscription).`,
      );
    }
    const query = sdk.query as (arg: { prompt: string; options: Record<string, unknown> }) => AsyncIterable<any>;

    const chunks: string[] = [];
    let resultText = '';
    let subtype: string | undefined;
    // Result message của Agent SDK có kèm usage/latency — bóc ra để log (subscription
    // không trả message.usage như Messages API, phải lấy từ đây).
    let usage: unknown;
    let durationMs: number | undefined;
    let numTurns: number | undefined;
    // Hạn mức gói (5h / 7 ngày): SDK phát message `rate_limit_event` khi thông tin
    // thay đổi — có lượt không phát cái nào, khi đó rateLimit = null và UsageTracker
    // giữ lại số của lần trước.
    let rateLimit: SubscriptionRateLimit | null = null;

    // webSearch: mở đúng WebSearch/WebFetch, mỗi lời gọi tool tốn 1 turn → maxTurns chặn số lần tìm.
    const web = params.webSearch;
    const allowed = web ? WEB_TOOLS : [];
    const iterator = query({
      prompt: params.userPrompt,
      options: {
        model:           params.model,
        systemPrompt:    params.system,   // string → THAY THẾ system prompt mặc định của Claude Code
        maxTurns:        web ? web.maxUses + 2 : 1,   // +turn trả lời cuối + dư 1; không web = single-shot
        // Không auto-approve gì — web tool được duyệt ở canUseTool (tên trong allowedTools sẽ che callback).
        allowedTools:    [],
        disallowedTools: BLOCKED_TOOLS.filter((t) => !allowed.includes(t)),
        // Ghìm độ sâu suy luận cho khớp đường API key → kiểm soát latency. Agent SDK
        // hỗ trợ đúng 2 lever như Messages API: thinking adaptive + effort (low..max).
        // KHÔNG dùng maxThinkingTokens (deprecated; trên Sonnet/Opus 4.6+ chỉ còn on/off).
        thinking:        { type: 'adaptive' },
        effort:          params.effort,
        // Chốt chặn cuối: từ chối mọi lời gọi tool ngoài danh sách dù model có thử.
        canUseTool:      async (toolName: string, input: Record<string, unknown>) => (
          allowed.includes(toolName)
            ? { behavior: 'allow', updatedInput: input }
            : { behavior: 'deny', message: 'tools disabled' }
        ),
        // Agent SDK spawn subprocess với env THAY THẾ (không merge) → phải kèm ...process.env
        // để giữ PATH và các biến kế thừa.
        env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token },
      },
    });

    for await (const message of iterator) {
      if (message?.type === 'assistant') {
        // Tùy version SDK: content nằm ở message.message.content hoặc message.content.
        const content = message.message?.content ?? message.content ?? [];
        for (const block of content) {
          if (block?.type === 'text' && typeof block.text === 'string') chunks.push(block.text);
        }
      } else if (message?.type === 'rate_limit_event') {
        rateLimit = toSubscriptionRateLimit(message.rate_limit_info) ?? rateLimit;
      } else if (message?.type === 'result') {
        subtype = message.subtype;
        if (typeof message.result === 'string') resultText = message.result;
        // duration_ms = tổng thời gian; usage.output_tokens = độ dài (thinking+text)
        // → hai số này giải thích vì sao cùng effort mà latency khác nhau giữa các model.
        usage      = message.usage;
        durationMs = message.duration_ms;
        numTurns   = message.num_turns;
      }
    }

    // Ưu tiên text tích lũy từ assistant (giống pipeline cũ: lọc text block, bỏ thinking).
    // Fallback về result string nếu assistant rỗng. Có web tool thì nhiều turn → text tích lũy
    // lẫn câu dẫn trước mỗi lần tìm ("để tôi tìm…") → lấy `result` (text của turn cuối).
    const text = (web ? resultText || chunks.join('') : chunks.join('') || resultText);
    return {
      text,
      meta:  { transport: this.name, subtype, durationMs, numTurns, usage, rateLimit },
      usage: normalizeUsage(usage),
      rateLimit,
    };
  }
}

/**
 * Chuẩn hoá `rate_limit_info` của Agent SDK về SubscriptionRateLimit.
 * `resetsAt` SDK trả dạng epoch number — nhận cả giây lẫn mili-giây (mốc 1e12 để phân biệt).
 */
function toSubscriptionRateLimit(info: unknown): SubscriptionRateLimit | null {
  if (typeof info !== 'object' || info === null) return null;
  const i = info as Record<string, unknown>;

  const epoch = typeof i.resetsAt === 'number' && Number.isFinite(i.resetsAt) ? i.resetsAt : null;
  const resetsAt = epoch == null
    ? null
    : new Date(epoch < 1e12 ? epoch * 1000 : epoch).toISOString();

  return {
    source:         'subscription',
    status:         typeof i.status === 'string' ? i.status : null,
    windowType:     typeof i.rateLimitType === 'string' ? i.rateLimitType : null,
    utilizationPct: typeof i.utilization === 'number' && Number.isFinite(i.utilization) ? i.utilization : null,
    resetsAt,
    capturedAt:     new Date().toISOString(),
  };
}

/** Bóc token từ `result.usage` của Agent SDK (cùng tên field với Messages API). */
function normalizeUsage(usage: unknown): TokenUsage | null {
  if (typeof usage !== 'object' || usage === null) return null;
  const u = usage as Record<string, unknown>;
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

  const result: TokenUsage = {
    inputTokens:         num(u.input_tokens),
    outputTokens:        num(u.output_tokens),
    cacheReadTokens:     num(u.cache_read_input_tokens),
    cacheCreationTokens: num(u.cache_creation_input_tokens),
  };
  const total = result.inputTokens + result.outputTokens + result.cacheReadTokens + result.cacheCreationTokens;
  return total > 0 ? result : null;
}
