export class QQBotApiError extends Error {
  public readonly httpStatus: number;
  public readonly errCode: number;
  public readonly traceId?: string;
  public readonly rawBody?: unknown;

  constructor(params: {
    httpStatus: number;
    errCode: number;
    message: string;
    traceId?: string;
    rawBody?: unknown;
  }) {
    super(params.message || `QQBot API error (${params.errCode})`);
    this.name = 'QQBotApiError';
    this.httpStatus = params.httpStatus;
    this.errCode = params.errCode;
    this.traceId = params.traceId;
    this.rawBody = params.rawBody;
  }
}

export type GatewayErrorCode = 'FATAL_CLOSE' | 'RETRY_EXHAUSTED';

export class GatewayError extends Error {
  public readonly code: GatewayErrorCode;
  public readonly closeCode?: number;

  constructor(message: string, code: GatewayErrorCode, closeCode?: number, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'GatewayError';
    this.code = code;
    this.closeCode = closeCode;
  }
}

/**
 * Strictly follows QQBot official retry whitelist (2026-12-18 API call guide):
 * ONLY 50000000..59999999 (server errors) and 40011027 (invalid/expired AccessToken) may be retried.
 */
export function isRetryableError(errCode: number): boolean {
  if (errCode === 40011027) return true;
  return errCode >= 50000000 && errCode <= 59999999;
}

export function isTokenInvalidError(errCode: number): boolean {
  return errCode === 40011027;
}

export function isRateLimitError(errCode?: number | null, message?: string): boolean {
  if (errCode === 50002 || errCode === 429) return true;
  if (!message) return false;
  return message.toLowerCase().includes('rate limit') || message.includes('100001');
}

export interface ErrorDiagnosis {
  retryable: boolean;
  category: 'permission' | 'window_expired' | 'rate_limit' | 'relation' | 'auth' | 'server' | 'validation' | 'unknown';
  title: string;
  userHint: string;
}

export function diagnoseError(errCode?: number | null, message?: string): ErrorDiagnosis {
  if (!errCode) {
    return {
      retryable: false,
      category: 'unknown',
      title: '未知错误',
      userHint: message || '请查看事件详情和日志排查原因。',
    };
  }

  if (errCode === 40034105) {
    return {
      retryable: false,
      category: 'permission',
      title: '群主动发言开关未打开',
      userHint: '请让群主或管理员在手机 QQ 打开该群 -> 点机器人头像资料卡 -> 打开「机器人主动在群聊内发言」开关，再重试发送。',
    };
  }

  if (errCode === 40054013) {
    return {
      retryable: false,
      category: 'permission',
      title: '用户关闭了主动消息接收',
      userHint: '对方在 QQ 客户端关闭了接收主动消息的开关，请勿重试，改为在对方发消息后回复或引导重新开启。',
    };
  }

  if (errCode === 40034005) {
    return {
      retryable: false,
      category: 'window_expired',
      title: '回复窗口已过期（超过 60 分钟）',
      userHint: '这条消息已超过 60 分钟的被动回复有效期，需要用户重新 @ 机器人或使用主动消息发送。',
    };
  }

  if (errCode === 40034145 || errCode === 40034146) {
    return {
      retryable: false,
      category: 'rate_limit',
      title: '已达到今日主动消息上限',
      userHint: '单个群或单个用户每天最多接收 1000 条主动消息，请降低发送频率或改用被动回复。',
    };
  }

  if (errCode === 50002 || errCode === 429) {
    return {
      retryable: true,
      category: 'rate_limit',
      title: '触发平台频率限制',
      userHint: '当前发送或流式刷新过于频繁，请稍后重试并适当增大节流间隔（建议 ≥ 500ms）。',
    };
  }

  if (errCode === 40035003) {
    return {
      retryable: false,
      category: 'validation',
      title: '素材图片校验不一致（MD5/ETag）',
      userHint: '上传到存储的文件 MD5 与 complete 阶段提交的不一致，请重新上传原图并确认 Content-Type 一致。',
    };
  }

  if (errCode === 40103011 || errCode === 40103012) {
    return {
      retryable: false,
      category: 'permission',
      title: '移除群成员权限未开启',
      userHint:
        errCode === 40103011
          ? '请先在 QQ 开放平台 Web 管理端打开「移除群成员」开关。'
          : '请让群主在手机 QQ 群机器人资料卡中打开「移除群成员」权限开关。',
    };
  }

  if (errCode === 40030013 || errCode === 40030017 || errCode === 40030018 || errCode === 40030021) {
    return {
      retryable: false,
      category: 'validation',
      title: '指令面板关联参数异常',
      userHint: message || '请确认面板为 specific 模式、op 为 add/del 且单次对象不超过 20 个。',
    };
  }

  if (errCode === 40011028 || errCode === 40054004 || errCode === 40034101 || errCode === 40011036) {
    return {
      retryable: false,
      category: 'relation',
      title: '群聊或好友关系已失效',
      userHint: '机器人可能已被移出群聊或对方删除了好友关系，请先停止向该对象发消息。',
    };
  }

  if (errCode === 40011027) {
    return {
      retryable: true,
      category: 'auth',
      title: '访问凭证已过期',
      userHint: '系统会自动刷新凭证并重试一次；若持续出现，请检查本地保存的 AppID 和 AppSecret 是否被重置。',
    };
  }

  if (errCode >= 50000000 && errCode <= 59999999) {
    return {
      retryable: true,
      category: 'server',
      title: 'QQ 平台临时服务异常',
      userHint: '平台服务端暂时繁忙，系统已按指数退避策略限制次数重试。',
    };
  }

  if (errCode >= 40000000 && errCode < 50000000) {
    return {
      retryable: false,
      category: 'validation',
      title: '请求参数或能力受限',
      userHint: message || '请检查消息格式、字段互斥关系（如 Markdown 不能同时传 content）以及当前账号是否具备该能力。',
    };
  }

  return {
    retryable: false,
    category: 'unknown',
    title: `接口返回异常 (${errCode})`,
    userHint: message || '请携带发生时间、AppID 与 trace_id 联系 QQ机器人开放平台小助手（QQ：3889000008）反馈排查。',
  };
}
