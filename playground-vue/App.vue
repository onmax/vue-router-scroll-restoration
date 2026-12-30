<script setup lang="ts">
import FixtureLayout from '../fixtures/FixtureLayout.vue'
</script>

<template>
  <FixtureLayout>
    <RouterView v-slot="{ Component, route }">
      <!-- The old page leaves before the new one mounts -->
      <Transition
        v-if="route.meta.swap"
        mode="out-in"
        :duration="100"
      >
        <component :is="Component" />
      </Transition>
      <Suspense v-else>
        <component
          :is="Component"
          :key="route.meta.keyed ? route.path : undefined"
        />
      </Suspense>
    </RouterView>
    <RouterLink
      to="/async?filter=1"
      replace
      data-testid="replace-query"
      hidden
    />
    <RouterLink
      v-for="to in ['/swap/other', '/keyed/2']"
      :key="to"
      :to="to"
      :data-testid="to"
      hidden
    />
  </FixtureLayout>
</template>
