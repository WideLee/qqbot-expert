import assert from 'node:assert/strict';
import type { E2ETestCase } from '@qqbot/starter/types';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const GROUP_ID = 'GRP_E2E_PRODUCT_01';

export function createGroupSummaryE2ESuite(): E2ETestCase[] {
  return [
    {
      name: 'buffers group messages and generates summary + valid PNG poster on @总结',
      async run(ctx) {
        ctx.simulator.setGroupState(GROUP_ID, {
          name: '产品共创体验群',
          proactiveEnabled: true,
          recvScope: 'all',
        });
        await ctx.simulator.injectGroupAddRobot({
          groupOpenid: GROUP_ID,
          groupName: '产品共创体验群',
        });

        const samples = [
          '今天把新版 WebUI 设计规范对齐好了，主色继续用 QQ 蓝。',
          '无头端到端仿真器需要校验 msg_seq 去重和 60 分钟回复窗口。',
          '群聊总结生成的海报最好支持中文高清渲染和一键下载。',
          '个人电脑默认走 WebSocket，上云后再切 CloudBase Webhook。',
          '大家下周先把投票模块和陪聊模块也按同样约定补齐。',
        ];
        for (let i = 0; i < samples.length; i += 1) {
          await ctx.simulator.injectGroupMessage({
            groupOpenid: GROUP_ID,
            memberOpenid: `MEM_0${i + 1}`,
            memberNickname: `成员${i + 1}`,
            content: samples[i],
          });
        }

        await ctx.simulator.injectGroupAtMessage({
          groupOpenid: GROUP_ID,
          memberOpenid: 'MEM_01',
          memberNickname: '产品小王',
          content: '总结',
        });

        // Verify valid PNG poster uploaded to QQBot simulator
        const uploads = ctx.simulator.getUploadedMedia();
        assert.ok(uploads.length >= 1, 'Expected at least 1 uploaded poster media');
        const posterBytes = uploads[0].bytes;
        assert.ok(posterBytes && posterBytes.length > 2000, `Expected PNG > 2KB, got ${posterBytes?.length ?? 0}`);
        assert.ok(posterBytes.subarray(0, 8).equals(PNG_MAGIC), 'Uploaded file is not a valid PNG');

        // Verify outbound markdown + keyboard + media messages
        const calls = ctx.simulator.getOutboundCalls();
        const groupMsgCalls = calls.filter((c) => c.method === 'POST' && c.path.includes(`/v2/groups/${GROUP_ID}/messages`));
        assert.ok(groupMsgCalls.length >= 2, 'Expected markdown message and poster media message');

        // Verify business event recorded with token usage
        const bizEvents = ctx.listEvents({ category: 'business', eventType: 'summary.created' });
        assert.ok(bizEvents.length >= 1, 'Expected summary.created business event');
        const payload = bizEvents[0].payload as { totalTokens?: number; posterUrl?: string };
        assert.ok((payload.totalTokens ?? 0) > 0, 'Expected non-zero totalTokens');

        // Verify poster URL is served by HTTP server with image/png
        const posterRes = await fetch(`${ctx.baseUrl}${payload.posterUrl}`, {
          headers: { Connection: 'close' },
        });
        assert.equal(posterRes.status, 200);
        assert.equal(posterRes.headers.get('content-type'), 'image/png');
        const httpPng = Buffer.from(await posterRes.arrayBuffer());
        assert.ok(httpPng.subarray(0, 8).equals(PNG_MAGIC));
      },
    },
    {
      name: 'handles keyboard interaction callback to regenerate poster',
      async run(ctx) {
        const beforeCount = ctx.simulator.getUploadedMedia().length;
        await ctx.simulator.injectInteraction({
          scene: 'group',
          groupOpenid: GROUP_ID,
          memberOpenid: 'MEM_02',
          buttonData: `group-summary:regenerate:${GROUP_ID}`,
        });
        const afterCount = ctx.simulator.getUploadedMedia().length;
        assert.equal(afterCount, beforeCount + 1, 'Expected regenerate button to upload a fresh poster');
      },
    },
    {
      name: 'runs scheduled daily summary via trigger and degrades gracefully on 40034105',
      async run(ctx) {
        // Virtual clock advance + scheduled run success
        ctx.simulator.clock.advance(24 * 60 * 60 * 1000);
        await ctx.triggerSchedule('group-summary', 'daily-summary');

        // Fault injection: proactive switch disabled (40034105)
        ctx.simulator.injectFault({
          matcher: (method, path) => method === 'POST' && path.includes(`/v2/groups/${GROUP_ID}/messages`),
          errCode: 40034105,
          message: 'proactive switch not enabled',
          remaining: 1,
        });
        await ctx.triggerSchedule('group-summary', 'daily-summary');

        const degraded = ctx.listEvents({ decision: 'degraded', sceneId: GROUP_ID });
        assert.ok(degraded.length >= 1, 'Expected degraded event recorded for 40034105');
        assert.ok(
          degraded[0].diagnosis?.includes('机器人主动在群聊内发言'),
          `Expected beginner-friendly diagnosis, got: ${degraded[0].diagnosis}`,
        );
      },
    },
    {
      name: 'exposes management APIs and masks LLM API keys strictly',
      async run(ctx) {
        const fakeKey = ['sk', 'super', 'secret', 'e2e', 'test', '999999'].join('-');
        const saveRes = await fetch(`${ctx.baseUrl}/api/modules/group-summary/config`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            posterTitlePrefix: '团队每日汇总',
            apiKey: fakeKey,
          }),
        });
        assert.equal(saveRes.status, 200);
        const saveText = await saveRes.text();
        assert.equal(saveText.includes(fakeKey), false, 'PUT /config must NEVER echo plaintext apiKey');

        const getRes = await fetch(`${ctx.baseUrl}/api/modules/group-summary/config`);
        assert.equal(getRes.status, 200);
        const getText = await getRes.text();
        assert.equal(getText.includes(fakeKey), false, 'GET /config must NEVER return plaintext apiKey');
        const getJson = JSON.parse(getText) as { apiKeyConfigured: boolean; apiKeyMasked: string; posterTitlePrefix: string };
        assert.equal(getJson.apiKeyConfigured, true);
        assert.ok(getJson.apiKeyMasked.includes('••••••'));
        assert.equal(getJson.posterTitlePrefix, '团队每日汇总');

        const overview = (await (await fetch(`${ctx.baseUrl}/api/modules/group-summary/overview`)).json()) as {
          groupCount: number;
          summaryCount: number;
          posterCount: number;
          totalTokens: number;
        };
        assert.ok(overview.groupCount >= 1);
        assert.ok(overview.summaryCount >= 3);
        assert.ok(overview.posterCount >= 3);
        assert.ok(overview.totalTokens > 0);

        const groups = (await (await fetch(`${ctx.baseUrl}/api/modules/group-summary/groups`)).json()) as {
          items: Array<{ groupOpenid: string; bufferedMessages: number }>;
        };
        assert.ok(groups.items.length >= 1);
        assert.ok(groups.items[0].bufferedMessages >= 5);

        const summaries = (await (await fetch(`${ctx.baseUrl}/api/modules/group-summary/summaries`)).json()) as {
          items: Array<{ posterUrl: string }>;
        };
        assert.ok(summaries.items.length >= 3);
        assert.ok(summaries.items[0].posterUrl.startsWith('/api/media/group-summary/'));
      },
    },
  ];
}
