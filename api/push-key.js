/** Entrega a chave pública VAPID para o navegador criar a inscrição de push. */
export default function handler(req, res) {
  const publicKey = process.env.VAPID_PUBLIC_KEY || '';
  res.setHeader('Cache-Control', 'no-store');
  if (!publicKey || !process.env.VAPID_PRIVATE_KEY || !process.env.FIREBASE_SERVICE_ACCOUNT) {
    res.status(404).json({ publicKey: null });
    return;
  }
  res.status(200).json({ publicKey });
}
