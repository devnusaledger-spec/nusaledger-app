export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { accessToken } = req.body;
  if (!accessToken) return res.status(400).json({ error: 'Missing accessToken' });

  try {
    const response = await fetch('https://api.minepi.com/v2/me', {
      headers: { Authorization: `Bearer ${accessToken}` }
    });

    if (!response.ok) {
      return res.status(401).json({ error: 'Invalid Pi access token' });
    }

    const userData = await response.json();
    return res.status(200).json({ verified: true, user: userData });
  } catch (err) {
    return res.status(500).json({ error: 'Pi API verification failed', details: err.message });
  }
}
