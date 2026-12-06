<template>
  <v-container class="faq-page">
    <h1>{{ $t('faq.title') }}</h1>

    <section class="questions">
      <h2>{{ $t('faq.questions') }}</h2>
      <section v-for="group in groups" :key="group.heading">
        <h3>{{ $t(group.heading) }}</h3>
        <details v-for="id in group.questions" :key="id">
          <summary>{{ $t(`faq.${id}.q`) }}</summary>
          <div class="answer">
            <p>{{ $t(`faq.${id}.a`) }}</p>
            <RouterLink v-if="group.route" :to="{ name: group.route }">{{ $t(group.heading) }}</RouterLink>
          </div>
        </details>
      </section>
    </section>

    <section class="report">
      <h2>{{ $t('faq.contact') }}</h2>
      <section class="contact-policy">
        <h3>{{ $t('faq.before') }}</h3>
        <p>{{ $t('faq.readFirst') }}</p>
        <p>{{ $t('faq.scope') }} {{ $t('faq.noAdvice') }}</p>
        <p>{{ $t('faq.ai') }}</p>
        <div class="ai-examples">
          <a v-for="example in aiExamples" :key="example.label" :href="example.image" target="_blank" rel="noopener noreferrer">
            <img :src="example.image" :width="example.width" :height="example.height" loading="lazy" alt="">
            <span>{{ $t(example.label) }}</span>
          </a>
        </div>
        <p>{{ $t('faq.report') }}</p>
      </section>
      <v-btn color="primary" href="https://wavebox.me/wave/33o1qew69rzi93db/" target="_blank" rel="noopener noreferrer" append-icon="mdi-open-in-new">
        {{ $t('faq.open') }}
      </v-btn>
    </section>
  </v-container>
</template>

<script setup lang="ts">
import desktopExample from '@/assets/guides/faq-ai-desktop.jpg';
import mobileExample from '@/assets/guides/faq-ai-mobile.jpg';

const aiExamples = [
  { image: desktopExample, width: 1666, height: 914, label: 'faq.geminiExample' },
  { image: mobileExample, width: 1206, height: 2414, label: 'faq.grokExample' },
];

const groups = [
  { heading: 'faq.general', questions: ['loading'] },
  { heading: 'tool.handCollection', route: 'handCollection', questions: ['save', 'transfer', 'missingCard'] },
  { heading: 'tool.deckExplorationTools', route: 'search', questions: ['noDecks'] },
  { heading: 'tool.examSimulator', route: 'examSimulator', questions: ['perfume', 'friend', 'bestRun', 'enemyDamage'] },
  { heading: 'faq.rooms', questions: ['data'] },
];
</script>

<style scoped>
.faq-page {
  max-width: 760px;
  padding-block: 24px 40px;
  color: #263238;
  line-height: 1.7;
}
h1 { font-size: clamp(1.45rem, 4vw, 2rem); line-height: 1.35; }
h2 { margin-bottom: 8px; font-size: 1.15rem; }
h3 { margin-bottom: 2px; font-size: 1rem; color: #365575; }
p + p { margin-top: 8px; }
section { margin-top: 24px; }
.contact-policy {
  margin-top: 0;
  padding: 16px 20px;
  border-inline-start: 4px solid #1565c0;
  border-radius: 4px;
  background: #f1f6fb;
}
.contact-policy h3 { margin-bottom: 8px; }
.ai-examples {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  gap: 12px;
  margin-block: 12px;
}
.ai-examples a { font-size: .875rem; }
.ai-examples img {
  display: block;
  width: 100%;
  height: clamp(110px, 25vw, 205px);
  object-fit: contain;
  background: #fff;
  border: 1px solid #d2dce5;
  border-radius: 4px;
  margin-bottom: 4px;
}
details { border-bottom: 1px solid #d2dce5; }
summary { padding: 13px 4px; font-weight: 600; cursor: pointer; }
.answer { padding: 0 6px 14px; }
.answer a { display: inline-block; margin-top: 6px; }
a { color: #15579d; }
.report { margin-bottom: 14px; }
.report .v-btn { margin-top: 12px; }
</style>
