const PUBLIC_HOST = 'a-word-to-someone.studio-orionn.com'
const ADMIN_HOST = 'admin.a-word-to-someone.studio-orionn.com'

export default {
  fetch(request: Request) {
    const url = new URL(request.url)
    url.protocol = 'https:'
    url.hostname = url.hostname.startsWith('admin.') ? ADMIN_HOST : PUBLIC_HOST
    return new Response(null, {
      status: 308,
      headers: {
        location: url.toString(),
        'cache-control': 'public, max-age=3600',
        'x-content-type-options': 'nosniff',
      },
    })
  },
}
