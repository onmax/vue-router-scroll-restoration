<script setup lang="ts">
import FixtureRows from '../FixtureRows.vue'
</script>

<!-- Several root elements and two unnamed scrollers, as in a list and a detail dashboard panel -->
<!-- eslint-disable vue/no-multiple-template-root -->
<template>
  <h1 data-testid="title">
    Panel
  </h1>
  <div
    data-testid="panel"
    class="panel"
  >
    <FixtureRows label="Panel" />
  </div>
  <div
    data-testid="detail"
    class="panel"
  >
    <FixtureRows label="Detail" />
  </div>
  <FixtureRows label="Outer" />
</template>

<style>
.panel { height: 300px; margin: 0 20px 20px; overflow-y: auto; border: 1px solid var(--line); border-radius: 8px; }
</style>
