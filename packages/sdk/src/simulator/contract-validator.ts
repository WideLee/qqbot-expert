import type {
  KeyboardPayload,
  SendC2CMessageRequest,
  SendGroupMessageRequest,
  SendStreamMessageRequest,
  UploadMediaRequest,
} from '../types.js';

export interface VirtualClock {
  now(): number;
  advance(ms: number): void;
  set(tsMs: number): void;
}

export function createVirtualClock(initialMs = Date.UTC(2026, 11, 26, 12, 0, 0)): VirtualClock {
  let current = initialMs;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
    set: (tsMs: number) => {
      current = tsMs;
    },
  };
}

export interface RecordedMessageWindow {
  msgId: string;
  scene: 'group' | 'c2c';
  targetId: string;
  receivedAtMs: number;
  maxReplies: number;
  usedSeqs: Set<number>;
}

export interface ValidationFailure {
  errCode: number;
  message: string;
}

const PASSIVE_WINDOW_MS = 60 * 60 * 1000; // 60 minutes per 2026-11-17 spec

export class ContractValidator {
  private readonly clock: VirtualClock;
  private readonly messageWindows = new Map<string, RecordedMessageWindow>();
  private readonly eventIds = new Map<string, { eventId: string; receivedAtMs: number; usedSeqs: Set<number> }>();

  constructor(clock: VirtualClock) {
    this.clock = clock;
  }

  public reset(): void {
    this.messageWindows.clear();
    this.eventIds.clear();
  }

  public registerInboundMessage(params: {
    msgId: string;
    scene: 'group' | 'c2c';
    targetId: string;
    botOwnerIsAdmin?: boolean;
  }): void {
    const maxReplies = params.scene === 'group' ? (params.botOwnerIsAdmin ? 50 : 5) : 4;
    this.messageWindows.set(params.msgId, {
      msgId: params.msgId,
      scene: params.scene,
      targetId: params.targetId,
      receivedAtMs: this.clock.now(),
      maxReplies,
      usedSeqs: new Set<number>(),
    });
  }

  public registerInboundEvent(eventId: string): void {
    this.eventIds.set(eventId, {
      eventId,
      receivedAtMs: this.clock.now(),
      usedSeqs: new Set<number>(),
    });
  }

  public validateKeyboard(keyboard?: KeyboardPayload): ValidationFailure | null {
    if (!keyboard) return null;
    if (keyboard.id) return null;
    const rows = keyboard.content?.rows;
    if (!rows) return null;
    if (rows.length > 5) {
      return { errCode: 40034010, message: `keyboard.content.rows 最多 5 行，当前 ${rows.length} 行` };
    }
    for (let r = 0; r < rows.length; r += 1) {
      const buttons = rows[r]?.buttons ?? [];
      if (buttons.length > 5) {
        return { errCode: 40034011, message: `keyboard 第 ${r + 1} 行最多 5 个按钮，当前 ${buttons.length} 个` };
      }
      for (let b = 0; b < buttons.length; b += 1) {
        const btn = buttons[b];
        if (!btn.render_data?.label) {
          return { errCode: 40034012, message: `keyboard 第 ${r + 1} 行第 ${b + 1} 个按钮缺少 render_data.label` };
        }
        if (![0, 1, 2].includes(btn.action?.type)) {
          return { errCode: 40034013, message: `keyboard 第 ${r + 1} 行第 ${b + 1} 个按钮 action.type 必须为 0/1/2` };
        }
      }
    }
    return null;
  }

  private validateMutualExclusion(
    payload: SendGroupMessageRequest | SendC2CMessageRequest,
  ): ValidationFailure | null {
    if (payload.msg_type === 0) {
      if (typeof payload.content !== 'string' || payload.content.length === 0) {
        return { errCode: 40034001, message: 'msg_type=0（纯文本）时 content 必填' };
      }
    } else if (payload.msg_type === 2) {
      if (!payload.markdown?.content) {
        return { errCode: 40034002, message: 'msg_type=2（Markdown）时 markdown.content 必填' };
      }
      if (payload.content && payload.content.length > 0) {
        return { errCode: 40034003, message: 'msg_type=2（Markdown）时 content 必须为空' };
      }
      if (payload.ark) {
        return { errCode: 40034003, message: 'msg_type=2（Markdown）时 ark 必须为空' };
      }
    } else if (payload.msg_type === 7) {
      if (!payload.media?.file_info) {
        return { errCode: 40034004, message: 'msg_type=7（富媒体）时 media.file_info 必填' };
      }
    } else if (payload.msg_type === 8) {
      if (!payload.card) {
        return { errCode: 40034004, message: 'msg_type=8（图文卡片）时 card 必填' };
      }
    }
    return this.validateKeyboard(payload.keyboard);
  }

  private validateReplyWindow(msgId?: string, eventId?: string, msgSeq = 1): ValidationFailure | null {
    if (msgId) {
      const win = this.messageWindows.get(msgId);
      if (!win) {
        return { errCode: 40034005, message: `回复消息 msg_id(${msgId}) 不存在或已失效` };
      }
      if (this.clock.now() - win.receivedAtMs > PASSIVE_WINDOW_MS) {
        return { errCode: 40034005, message: '回复消息 msg_id 已过期（超过 60 分钟）' };
      }
      if (win.usedSeqs.has(msgSeq)) {
        return { errCode: 40054005, message: `重复的 msg_id + msg_seq(${msgSeq}) 被平台去重拦截` };
      }
      if (win.usedSeqs.size >= win.maxReplies) {
        return { errCode: 40034006, message: `该 msg_id 已超过最大被动回复次数 (${win.maxReplies})` };
      }
      win.usedSeqs.add(msgSeq);
      return null;
    }

    if (eventId) {
      const win = this.eventIds.get(eventId);
      if (!win) {
        return { errCode: 40034005, message: `回复事件 event_id(${eventId}) 不存在或已失效` };
      }
      if (this.clock.now() - win.receivedAtMs > PASSIVE_WINDOW_MS) {
        return { errCode: 40034005, message: '回复事件 event_id 已过期' };
      }
      if (win.usedSeqs.has(msgSeq)) {
        return { errCode: 40054005, message: `重复的 event_id + msg_seq(${msgSeq}) 被拦截` };
      }
      win.usedSeqs.add(msgSeq);
    }

    return null;
  }

  public validateGroupMessage(payload: SendGroupMessageRequest): ValidationFailure | null {
    const basic = this.validateMutualExclusion(payload);
    if (basic) return basic;
    return this.validateReplyWindow(payload.msg_id, payload.event_id, payload.msg_seq ?? 1);
  }

  public validateC2CMessage(payload: SendC2CMessageRequest): ValidationFailure | null {
    const basic = this.validateMutualExclusion(payload);
    if (basic) return basic;
    if (payload.suggest_prompt) {
      if (payload.suggest_prompt.length > 3) {
        return { errCode: 40034020, message: 'suggest_prompt 最多 3 条' };
      }
      for (const item of payload.suggest_prompt) {
        if (!item.text || item.text.length > 20) {
          return { errCode: 40034021, message: '每条 suggest_prompt 长度需为 1..20 字' };
        }
      }
    }
    if (!payload.is_wakeup) {
      return this.validateReplyWindow(payload.msg_id, payload.event_id, payload.msg_seq ?? 1);
    }
    return null;
  }

  public validateStreamMessage(payload: SendStreamMessageRequest): ValidationFailure | null {
    if (payload.suggest_prompt && payload.suggest_prompt.length > 0) {
      if (payload.input_state !== 20) {
        return { errCode: 40034022, message: '流式消息 suggest_prompt 只能在 input_state=20 时携带' };
      }
      if (payload.suggest_prompt.length > 3) {
        return { errCode: 40034020, message: 'suggest_prompt 最多 3 条' };
      }
      for (const item of payload.suggest_prompt) {
        if (!item.text || item.text.length > 20) {
          return { errCode: 40034021, message: '每条 suggest_prompt 长度需为 1..20 字' };
        }
      }
    }
    return null;
  }

  public validateUploadMedia(payload: UploadMediaRequest): ValidationFailure | null {
    if (payload.upload_id) return null;
    if (!payload.url && !payload.file_data) {
      return { errCode: 40034030, message: '上传富媒体必须提供 url、file_data 或 upload_id' };
    }
    if (!payload.file_type || ![1, 2, 3, 4].includes(payload.file_type)) {
      return { errCode: 40034031, message: 'file_type 必须为 1/2/3/4' };
    }
    return null;
  }
}
