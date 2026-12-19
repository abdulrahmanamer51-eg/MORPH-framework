/*
 * Checks the OpenAI / Anthropic setup in .env without the API server: key present, model id, model listed for the key,
 * and one tiny real request per configured provider (a few tokens). Never prints keys.
 *   npx tsx scripts/check_cloud_keys.ts [openai=<model id>] [anthropic=<model id>]   (override the .env model ids)
 */
import dotenv from 'dotenv';
import { CLOUD_PROVIDERS, callCloudLlm, cloudKeyConfigured, cloudModelFor, listCloudModels } from '../server/cloudLlm';

dotenv.config();

(async () => {
  const catalog = await listCloudModels();
  const overrides = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=') as [string, string]));
  for (const p of CLOUD_PROVIDERS) {
    const model = cloudModelFor(p, overrides[p]);
    const info = catalog[p];
    if (!cloudKeyConfigured(p)) {
      console.log(`${p}: no API key in .env`);
      continue;
    }
    console.log(`${p}: key present; model ${model ?? '(not set)'}; ${info.error ? `listing models failed: ${info.error}` : `${info.models?.length ?? 0} models available to this key, configured model ${model && info.models?.includes(model) ? 'IS' : 'is NOT'} in the list`}`);
    if (info.models && model && !info.models.includes(model)) {
      const close = info.models.filter((m) => m.toLowerCase().includes(model.toLowerCase().split(/[-.:]/)[0])).slice(0, 15);
      if (close.length) console.log(`  similar ids: ${close.join(', ')}`);
    }
    if (!model) continue;
    try {
      const t0 = Date.now();
      const r = await callCloudLlm({
        provider: p,
        model,
        system: 'Respond strictly as JSON.',
        prompt: 'Return the JSON object {"ok": true} and nothing else.',
        temperature: 0.2,
        seed: 1,
      });
      console.log(`  test request OK in ${Date.now() - t0} ms: answer ${r.text.trim().slice(0, 60)}; model reported ${r.modelReported}; tokens in/out ${r.promptTokens}/${r.outputTokens}`);
    } catch (e: any) {
      console.log(`  test request FAILED: ${e.message}`);
    }
  }
  const { droppedParams } = await import('../server/cloudLlm');
  if (droppedParams.size) console.log(`parameters rejected by a model (dropped): ${[...droppedParams].join(', ')}`);
})();
