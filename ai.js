// Branchement des IA vidéo (photo -> clip animé). Les fournisseurs sont essayés dans l'ordre de AI_PROVIDERS ; si le premier échoue, le suivant prend le relais.
const { FAL_KEY = '', RUNWAY_KEY = '', AI_PROVIDERS = 'fal,runway', FAL_MODEL = 'fal-ai/kling-video/v1.6/standard/image-to-video', FAL_IMAGE_FIELD = 'image_url',
  FAL_DURATION = '5', RUNWAY_MODEL = 'gen4_turbo' } = process.env;
const KEYS = { fal: FAL_KEY, runway: RUNWAY_KEY };
export const providers = () => AI_PROVIDERS.split(',').map(s => s.trim()).filter(p => KEYS[p]);
const PROMPT = n => `Smooth slow camera movement showcasing the product "${n}", vertical 9:16 advertising video, clean bright lighting, no text, no logo`;
async function j(url, opt) { const r = await fetch(url, opt); if (!r.ok) throw new Error(`${new URL(url).host} ${r.status}`); return r.json(); }
const FH = { Authorization: `Key ${FAL_KEY}`, 'Content-Type': 'application/json' };
const RH = { Authorization: `Bearer ${RUNWAY_KEY}`, 'X-Runway-Version': '2024-11-06', 'Content-Type': 'application/json' };
const P = {
  fal: { // une seule clé : Kling, Seedance et d'autres modèles, selon FAL_MODEL (à vérifier dans la fiche du modèle : nom du champ image et durée)
    start: async ({ image, product }) => { const r = await j(`https://queue.fal.run/${FAL_MODEL}`, { method: 'POST', headers: FH, body: JSON.stringify({ prompt: PROMPT(product), [FAL_IMAGE_FIELD]: image, duration: FAL_DURATION }) }); return { status_url: r.status_url, result_url: r.response_url }; },
    check: async m => { const s = await j(m.status_url, { headers: FH });
      if (s.status === 'COMPLETED') { const r = await j(m.result_url, { headers: FH }), u = r.video?.url || r.data?.video?.url; return u ? { done: u } : { failed: true }; }
      return ['FAILED', 'CANCELED'].includes(s.status) ? { failed: true } : {}; } },
  runway: { // TODO : confirmer le modèle et la version de l'API au premier essai
    start: async ({ image, product }) => ({ task: (await j('https://api.dev.runwayml.com/v1/image_to_video', { method: 'POST', headers: RH, body: JSON.stringify({ model: RUNWAY_MODEL, promptImage: image, promptText: PROMPT(product), ratio: '720:1280', duration: 5 }) })).id }),
    check: async m => { const t = await j(`https://api.dev.runwayml.com/v1/tasks/${m.task}`, { headers: RH });
      return t.status === 'SUCCEEDED' && t.output?.[0] ? { done: t.output[0] } : ['FAILED', 'CANCELLED'].includes(t.status) ? { failed: true } : {}; } }
};
export async function startJob(args) { // essaie chaque fournisseur configuré jusqu'à ce que l'un accepte
  for (const name of providers()) { try { return { provider: name, meta: await P[name].start(args) }; } catch (e) { console.error('IA', name, e.message); } }
  throw new Error('Aucun fournisseur IA disponible');
}
export const checkJob = (provider, meta) => P[provider].check(meta);
