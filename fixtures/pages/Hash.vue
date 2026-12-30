<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'

// With `?late` the sections arrive after the page shows
const shown = ref(!('late' in useRoute().query))
onMounted(() => setTimeout(() => shown.value = true, 1000))
</script>

<template>
  <div>
    <h1 data-testid="title">
      Hash
    </h1>
    <RouterLink
      to="/hash#secci%C3%B3n-%2541"
      data-testid="hash-encoded"
    >
      Encoded
    </RouterLink>
    <section
      v-for="index in shown ? 10 : 0"
      :id="`section-${index}`"
      :key="index"
      :data-testid="`section-${index}`"
      class="section"
    >
      Section {{ index }}
    </section>
    <!-- Vue Router decodes the hash once: the id is `sección-%41`, not `sección-A` -->
    <section
      id="sección-%41"
      data-testid="section-encoded"
      class="section"
    >
      Encoded
    </section>
    <div class="section" />
  </div>
</template>

<style>
.section { height: 600px; box-sizing: border-box; padding: 16px 20px; scroll-margin-top: 40px; border-top: 1px solid var(--line); font-weight: 500; }
</style>
