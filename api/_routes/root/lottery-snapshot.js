import lotteryHandler from 'open-lottery/api/router.js';
import { describeRegulationSchedule, REGULATION_CAMPAIGN_ID } from '../../../shared/regulationLottery.js';
import { getSupabaseAdminClient } from '../../_lib/authAdmin.js';
import { rejectDisallowedBrowserOrigin } from '../../_lib/http.js';
import { resolveBearerRequestUser } from '../../_lib/siteAuth.js';
import { loadCurrentLotteryParticipation } from './summer-lottery-backend.js';

export async function lotteryParticipation(req, res, {
  getAdmin = getSupabaseAdminClient,
  authenticate = resolveBearerRequestUser,
  load = loadCurrentLotteryParticipation,
} = {}) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (rejectDisallowedBrowserOrigin(req, res, { methods: 'GET, OPTIONS', headers: 'Authorization' })) return;
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET, OPTIONS');
    return res.status(405).json({ success: false, code: 'method_not_allowed' });
  }
  try {
    const adminClient = getAdmin();
    if (!adminClient) return res.status(503).json({ success: false, code: 'lottery_unavailable' });
    const auth = await authenticate(req, { adminClient });
    if (!auth.ok || !auth.user?.id) {
      return res.status(auth.status || 401).json({ success: false, code: auth.code || 'authentication_required' });
    }
    const data = await load(adminClient, auth.user.id);
    return res.status(200).json({ success: true, data, meta: { ownerId: auth.user.id } });
  } catch {
    return res.status(503).json({ success: false, code: 'lottery_unavailable' });
  }
}

export default function lotterySnapshot(req, res) {
  const query = new URL(req.url || '/', 'https://lottery.local').searchParams;
  if (query.get('view') === 'participation') return lotteryParticipation(req, res);
  const sendJson = res.json.bind(res);
  res.json = (payload) => {
    const { campaign, site } = payload?.data ?? {};
    if (campaign?.id === REGULATION_CAMPAIGN_ID && campaign.closesAt && campaign.drawsAt) {
      // Use the live schedule in the existing rules, including after a reschedule.
      const timingRule = site?.rules?.items?.find(item => item.title === '活动时间');
      if (timingRule) timingRule.description = describeRegulationSchedule(campaign);
    }
    return sendJson(payload);
  };
  return lotteryHandler(req, res);
}
