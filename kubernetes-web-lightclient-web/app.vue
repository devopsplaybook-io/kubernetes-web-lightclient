<template>
  <div id="page-layout">
    <header>
      <NuxtPwaManifest />
      <Navigation />
    </header>
    <main>
      <OfflineBanner />
      <NuxtPage />
      <AlertMessages id="page-alert-messages" />
    </main>
    <GlobalSearchPalette />
    <!-- Shared PWA update prompt: a new build is applied only on user action -->
    <AppUpdatePrompt />
  </div>
</template>

<script setup>
import { provide } from "vue";
import { CommonWebThemeKey } from "./services/Theme";

useAppHeight();
provide(CommonWebThemeKey, useTheme());
</script>

<style>
#page-layout {
  display: grid;
  grid-template-columns: 1fr;
  grid-template-rows: auto 1fr;
  width: 100vw;
  height: 100vh;
  height: 100dvh;
  overflow: hidden !important;
}

/* Layout */

#page-layout > header {
  height: auto;
  min-height: var(--header-height, 4rem);
  padding: 0;
}

#page-layout > main {
  grid-column: 1;
  grid-row: 2;
  overflow-x: hidden;
  overflow-y: auto;
  width: 100%;
  height: auto;
  padding: 0.5em;
}

#page-alert-messages {
  position: fixed;
  right: 3rem;
  bottom: 3rem;
  max-width: 80vw;
}

/* Common Component */

.actions i {
  font-size: 1.3em;
  cursor: pointer;
  margin-left: 0.5em;
  margin-right: 0.5em;
}

/* Aninations */

.fade-in-slow {
  animation: fadeIn 2s;
}
.fade-in-fast {
  animation: fadeIn 0.5s;
}
@keyframes fadeIn {
  0% {
    opacity: 0;
  }
  100% {
    opacity: 1;
  }
}

.blink {
  transition: all 1s ease-in-out;
  animation: blink normal 3s infinite ease-in-out;
}
@keyframes blink {
  0% {
    color: inherit;
  }
  50% {
    color: #039be5;
  }
  100% {
    color: inherit;
  }
}

.vue-apexcharts,
[role="button"] {
  padding: 0;
  background: none;
  border: none;
  padding: 0;
  margin: 0;
  font: inherit;
  color: inherit;
  appearance: none;
}

/* apexcharts >= 7.6.1 prepends its stylesheet to <head>, so Pico's global
   [type=button] rule (equal specificity, later in the head) restyles the
   toolbar icons into large themed buttons and paints them white
   (--pico-primary-inverse) — invisible on the light-theme toolbar. Higher
   specificity wins regardless of order; color: inherit restores the app's
   theme-aware body text color (dark slate in light theme, light gray in dark). */
.vue-apexcharts .apexcharts-toolbar > button {
  width: 26px;
  height: 24px;
  min-width: 0;
  min-height: 0;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  box-shadow: none;
  transform: none;
  filter: none;
  color: inherit;
}
</style>
