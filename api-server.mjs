import http from 'node:http';

const PORT = 3000;
const ENDPOINT = 'https://fra.cloud.appwrite.io/v1';
const PROJECT = '6b07ab18000a7a4b0bcc';

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.url === '/api/health' && req.method === 'GET') {
    res.writeHead(200);
    return res.end(JSON.stringify({
      success: true,
      service: 'MAFIA MAN API',
      status: 'online'
    }));
  }

  if (req.url === '/api/me' && req.method === 'GET') {
    const jwt = req.headers['x-appwrite-jwt'];

    if (!jwt || typeof jwt !== 'string') {
      res.writeHead(401);
      return res.end(JSON.stringify({
        success: false,
        message: 'توکن ورود ارسال نشده است.'
      }));
    }

    try {
      const response = await fetch(`${ENDPOINT}/account`, {
        method: 'GET',
        headers: {
          'X-Appwrite-Project': PROJECT,
          'X-Appwrite-JWT': jwt
        },
        signal: AbortSignal.timeout(10000)
      });

      const data = await response.json();

      if (!response.ok) {
        res.writeHead(401);
        return res.end(JSON.stringify({
          success: false,
          message: 'اعتبارسنجی حساب Appwrite ناموفق بود.'
        }));
      }

      res.writeHead(200);
      return res.end(JSON.stringify({
        success: true,
        user: {
          id: data.$id,
          name: data.name
        }
      }));
    } catch (error) {
      res.writeHead(502);
      return res.end(JSON.stringify({
        success: false,
        message: 'ارتباط با Appwrite برقرار نشد.'
      }));
    }
  }

  res.writeHead(404);
  res.end(JSON.stringify({
    success: false,
    message: 'مسیر پیدا نشد.'
  }));
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`MAFIA MAN API listening on 127.0.0.1:${PORT}`);
});
