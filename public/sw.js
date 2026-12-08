// عامل خدمة بسيط ليصبح التطبيق قابلاً للتثبيت على الشاشة الرئيسية
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
