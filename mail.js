// Envoi des codes de connexion par e-mail (Brevo, offre gratuite). Sans clés, et hors production, le code s'affiche dans les journaux (mode essai).
const { BREVO_API_KEY, MAIL_FROM, MAIL_FROM_NAME = 'UCL MARKET PLACE', NODE_ENV } = process.env;
export async function sendMail(to, subject, text) {
  if (!BREVO_API_KEY || !MAIL_FROM) {
    if (NODE_ENV === 'production') throw new Error('E-mail non configuré');
    console.log('[EMAIL test]', to, text);
    return;
  }
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: { name: MAIL_FROM_NAME, email: MAIL_FROM }, to: [{ email: to }], subject, textContent: text })
  });
  if (!r.ok) throw new Error('Brevo ' + r.status);
}
