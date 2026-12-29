<script setup lang="ts">
import FixtureRows from '../FixtureRows.vue'
</script>

<!-- Several root elements and an unnamed scroller, as in a dashboard panel with its own body -->
<template>
  <!-- eslint-disable-next-line vue/no-multiple-template-root -->
  <h1 data-testid="title">
    Panel
  </h1>
  <div
    data-testid="panel"
    class="panel"
  >
    <FixtureRows label="Panel" />
  </div>
  <FixtureRows label="Outer" />
</template>

<style>
.panel { height: 300px; margin: 0 20px 20px; overflow-y: auto; border: 1px solid var(--line); border-radius: 8px; }
</style>
