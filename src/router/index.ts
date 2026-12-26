// Composables
import { createRouter, createWebHistory } from 'vue-router'

const routes = [
  {
    path: '/',
    name: 'top',
    component: () => import('@/views/top.vue'),
  },
  {
    path: '/twst/top',
    name: 'twstTop',
    component: () => import('@/views/top.vue'),
  },
  {
    path: '/twst/faq',
    name: 'faq',
    component: () => import('@/views/faq.vue'),
  },
  {
    path: '/twst/drop',
    name: 'drop',
    component: () => import('@/views/drop.vue'),
  },
  {
    path: '/twst/sam',
    name: 'sam',
    component: () => import('@/views/sam.vue'),
  },
  {
    path: '/twst/grow',
    name: 'grow',
    component: () => import('@/views/grow.vue'),
  },
  {
    path: '/twst/other',
    name: 'other',
    component: () => import('@/views/other.vue'),
  },
  {
    path: '/twst/comfort',
    name: 'comfort',
    component: () => import('@/views/redirect.vue'),
  },
  {
    path: '/twst/invite',
    name: 'invite',
    component: () => import('@/views/redirect.vue'),
  },
  {
    path: '/twst/simulator',
    name: 'simulator',
    component: () => import('@/views/redirect.vue'),
  },
  {
    path: '/twst/search',
    name: 'search',
    component: () => import('@/views/search.vue'),
  },
  {
    path: '/twst/hand',
    name: 'hand',
    component: () => import('@/views/hand.vue'),
  },
  {
    path: '/twst/hand-collection',
    name: 'handCollection',
    component: () => import('@/views/HandCollection.vue'),
  },
  {
    path: '/twst/relation',
    name: 'relation',
    component: () => import('@/views/relation.vue'),
  },
  {
    path: '/twst/calc-atk-exam',
    name: 'calcATK',
    component: () => import('@/views/calcATK.vue'),
  },
  {
    path: '/twst/calc-def-exam',
    name: 'calcDEF',
    component: () => import('@/views/calcDEF.vue'),
  },
  {
    path: '/twst/calc-basic-exam',
    name: 'calcBASIC',
    component: () => import('@/views/calcBASIC.vue'),
  },
  {
    path: '/twst/exam-search',
    name: 'examSearch',
    redirect: (to: any) => ({ name: 'examSimulator', query: { ...to.query, tab: 'search' } }),
  },
  {
    path: '/twst/exam-benchmark',
    name: 'examBenchmark',
    component: () => import('@/views/examBenchmark.vue'),
  },
  {
    path: '/twst/exam-simulator',
    name: 'examSimulator',
    component: () => import('@/views/examSimulator.vue'),
  },
  {
    path: '/twst/data',
    name: 'data',
    component: () => import('@/views/data.vue'),
  },
  {
    path: '/twst/status-plot',
    name: 'statusPlot',
    component: () => import('@/views/statusPlot.vue'),
  },
  {
    path: '/twst/buddyDuo',
    name: 'buddyDuo',
    component: () => import('@/views/buddyDuo.vue'),
  },
  {
    path: '/twst/finisherDamage',
    name: 'finisherDamage',
    component: () => import('@/views/finisherDamage.vue'),
  },
  {
    path: '/twst/retire',
    name: 'retire',
    component: () => import('@/views/retire.vue'),
  },
  {
    path: '/twst/sim',
    name: 'sim',
    component: () => import('@/views/sim.vue'),
  },
  { path: '/twst/', component: () => import('@/views/top.vue') },
  // キャッチオールルート - マッチしないパスをトップページにリダイレクト
  { path: '/:pathMatch(.*)*', redirect: '/' }
]

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes,
})

// Google Analytics tracking for route changes
router.afterEach((to) => {
  // Check if gtag is available (Google Analytics loaded)
  if (typeof window !== 'undefined' && window.gtag) {
    window.gtag('config', 'G-4RSRD920TZ', {
      page_path: to.fullPath.split('#')[0],
      page_location: window.location.href.split('#')[0],
      page_title: to.name as string || document.title,
    })
  }
})

export default router
