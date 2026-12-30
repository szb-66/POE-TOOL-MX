<template>
  <div class="app-root" :class="appThemeClass">
    <ContextLoadingFeedback v-if="!route.meta.noLayout" />
    <template v-if="!route.meta.noLayout">
      <TitleBar />
      <div class="main-content-wrapper">
        <MainLayout>
          <router-view v-slot="{ Component, route: currentRoute }">
            <KeepAlive :max="MAIN_VIEW_KEEP_ALIVE_MAX" :exclude="excludedKeepAliveNames">
              <component :is="Component" :key="currentRoute.path" />
            </KeepAlive>
          </router-view>
        </MainLayout>
      </div>
      <ConfigurationGuideDialog />
      <OnboardingWizardDialog />
      <ElevationBlockedDialog />
      <QuickCommandPalette />
    </template>
    <router-view v-else />
  </div>
</template>

<script setup>
import { computed, defineAsyncComponent, onMounted, onUnmounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
const MainLayout = defineAsyncComponent(() => import('./components/Layout/MainLayout.vue'))
const TitleBar = defineAsyncComponent(() => import('./components/Layout/TitleBar.vue'))
const ConfigurationGuideDialog = defineAsyncComponent(() => import('./domains/configurationGuide/ConfigurationGuideDialog.vue'))
const OnboardingWizardDialog = defineAsyncComponent(() => import('./domains/onboarding/OnboardingWizardDialog.vue'))
const ElevationBlockedDialog = defineAsyncComponent(() => import('./components/common/ElevationBlockedDialog.vue'))
const QuickCommandPalette = defineAsyncComponent(() => import('./components/Layout/QuickCommandPalette.vue'))
const ContextLoadingFeedback = defineAsyncComponent(() => import('./components/common/ContextLoadingFeedback.vue'))
import { reportStartupEvent } from './utils/startupReporter'
import { markMainRuntimeSettled } from './startup/readiness'
import { resolveWindowTheme, syncMainWindowTheme } from './theme/mainWindowTheme'
import { installMainWindowChromeSync } from './theme/mainWindowChrome'
import { MAIN_VIEW_KEEP_ALIVE_MAX, resolveExcludedKeepAliveNames } from './router/keepAlive'
import { useFeatureModulesStore } from './stores/featureModules'
import { useOnboardingStore } from './domains/onboarding/onboardingStore'

const route = useRoute()
const router = useRouter()
let runtimeDispose = null
let runtimeModuleDispose = null
let chromeDispose = null
let runtimeGeneration = 0
let isUnmounted = false

const appThemeClass = computed(() => `${resolveWindowTheme(route)}-window`)
const featureModulesStore = useFeatureModulesStore()
const excludedKeepAliveNames = computed(() => resolveExcludedKeepAliveNames(featureModulesStore.disabledFeatureIds))

watch(() => route.fullPath, () => syncMainWindowTheme(route), { immediate: true })

// ponytail: HMR 批次后重申主题类，防止热更新链路移除主题类后丢失当前配色
if (import.meta.hot) {
  import.meta.hot.on('vite:afterUpdate', () => syncMainWindowTheme(route))
}

onMounted(() => {
  if (route.meta.noLayout) return
  isUnmounted = false
  chromeDispose = installMainWindowChromeSync()
  const onboardingStore = useOnboardingStore()
  const existingProfileBeforeRuntime = onboardingStore.hasExistingUserProfile()
  if (!window.electronAPI) {
    onboardingStore.evaluateStartupPrompt({ existingProfileDetected: existingProfileBeforeRuntime })
    return
  }
  const generation = ++runtimeGeneration
  void import('./startup/mainRuntime')
    .then(({ initializeMainRuntime, disposeMainRuntime }) => {
      if (isUnmounted || generation !== runtimeGeneration) return null
      runtimeModuleDispose = disposeMainRuntime
      return initializeMainRuntime({ router })
    })
    .then((result) => {
      if (!result) return
      if (isUnmounted || generation !== runtimeGeneration) {
        result.dispose?.()
        return
      }
      if (result.cancelled) return
      runtimeDispose = result.dispose
      if (result.warnings.length) {
        reportStartupEvent('renderer-runtime-failed', result.warnings.map(item => item.name).join(','))
      } else {
        reportStartupEvent('renderer-runtime-ready')
      }
      onboardingStore.evaluateStartupPrompt({ existingProfileDetected: existingProfileBeforeRuntime })
    })
    .catch((error) => {
      if (isUnmounted || generation !== runtimeGeneration) return
      markMainRuntimeSettled([{ name: 'main-runtime', error: String(error?.message || error) }])
      reportStartupEvent('renderer-runtime-failed', error)
    })
})

onUnmounted(() => {
  isUnmounted = true
  runtimeGeneration += 1
  chromeDispose?.()
  chromeDispose = null
  const dispose = runtimeDispose || runtimeModuleDispose
  runtimeDispose = null
  runtimeModuleDispose = null
  dispose?.()
})
</script>

<style scoped>
.app-root {
  width: 100%;
  height: 100vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.main-content-wrapper {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  position: relative;
  /* Ensure it takes remaining space */
  display: flex; 
  flex-direction: column;
}

/* Ensure MainLayout takes full height of wrapper */
:deep(.main-layout) {
  flex: 1;
  min-height: 0;
  height: 100%;
}
</style>
