<template>
  <div class="connect-wrapper">
    <ThemeToggle class="connect-theme" />
    <div class="connect-card">
      <h1>SVWS MA2LBV</h1>
      <p class="version">v{{ version }}</p>
      <p class="subtitle">Verbindung zum SVWS-Server</p>

      <form @submit.prevent="handleConnect">
        <div class="field">
          <label for="url">Server-URL</label>
          <InputText
            id="url"
            v-model="form.baseUrl"
            placeholder="https://svws-server.example.de"
            :disabled="loading"
          />
        </div>
        <div class="field">
          <label for="schema">Schema</label>
          <div v-if="schemata.length > 0" class="select-wrap">
            <select
              id="schema"
              class="p-inputtext schema-select"
              :value="schemaAuswahl"
              :disabled="loading"
              @change="onSchemaAuswahl(($event.target as HTMLSelectElement).value)"
            >
              <option value="" disabled>Datenbank wählen …</option>
              <option v-for="name in schemata" :key="name" :value="name">{{ name }}</option>
              <option :value="ANDERE">Andere (manuell eingeben) …</option>
            </select>
            <i class="pi pi-chevron-down select-icon" aria-hidden="true" />
          </div>
          <InputText
            v-if="schemata.length === 0 || manualMode"
            id="schema-manuell"
            v-model="form.schema"
            placeholder="schulname"
            :disabled="loading"
            :aria-label="schemata.length > 0 ? 'Schema manuell eingeben' : undefined"
          />
        </div>
        <div class="field">
          <label for="user">Benutzername</label>
          <InputText
            id="user"
            v-model="form.username"
            :disabled="loading"
          />
        </div>
        <div class="field">
          <label for="pass">Passwort</label>
          <Password
            id="pass"
            v-model="form.password"
            :feedback="false"
            toggleMask
            :disabled="loading"
          />
        </div>

        <Message v-if="fehler" severity="error">{{ fehler }}</Message>

        <Button
          type="submit"
          label="Verbinden"
          :loading="loading"
          class="w-full"
        />
        <Button
          type="button"
          label="Ohne Verbindung arbeiten"
          severity="secondary"
          text
          class="w-full offline-btn"
          :disabled="loading"
          @click="ohneVerbindung"
        />
      </form>
    </div>
    <LegalFooter />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { version } from '../../package.json'
import { useRouter } from 'vue-router'
import InputText from 'primevue/inputtext'
import Password from 'primevue/password'
import Button from 'primevue/button'
import Message from 'primevue/message'
import { useAuthStore } from '@/stores/auth'
import { useServerSyncStore } from '@/stores/serverSync'
import LegalFooter from '@/components/LegalFooter.vue'
import ThemeToggle from '@/components/ThemeToggle.vue'
import { fetchSchemaList } from '@/utils/schemaList'

const router = useRouter()
const auth = useAuthStore()
const sync = useServerSyncStore()

const VERBINDUNG_KEY = 'svws-ma2lbv-verbindung'
const ANDERE = '__andere__'
// Selbstsignierte Zertifikate: Electron und Dev-Proxy akzeptieren sie ohnehin, daher keine eigene Option
const TRUST_SELF_SIGNED = true

/** Zuletzt erfolgreich verwendete Verbindung (nur URL und Schema, nie Zugangsdaten) */
function ladeVerbindung(): { baseUrl: string, schema: string } {
  try {
    const raw = JSON.parse(localStorage.getItem(VERBINDUNG_KEY) ?? '{}') as { baseUrl?: unknown, schema?: unknown }
    return {
      baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : '',
      schema: typeof raw.schema === 'string' ? raw.schema : '',
    }
  } catch {
    return { baseUrl: '', schema: '' }
  }
}

function speichereVerbindung(baseUrl: string, schema: string) {
  try {
    localStorage.setItem(VERBINDUNG_KEY, JSON.stringify({ baseUrl, schema }))
  } catch { /* nicht verfügbar */ }
}

// Vorrang: .env (nur Dev), dann gespeicherter Wert
const gespeichert = ladeVerbindung()
const form = ref({
  baseUrl: (import.meta.env.DEV ? import.meta.env.VITE_SVWS_URL : '') || gespeichert.baseUrl,
  schema: (import.meta.env.DEV ? import.meta.env.VITE_SVWS_SCHEMA : '') || gespeichert.schema,
  username: import.meta.env.DEV ? (import.meta.env.VITE_SVWS_USERNAME ?? '') : '',
  password: import.meta.env.DEV ? (import.meta.env.VITE_SVWS_PASSWORD ?? '') : '',
})

const schemata = ref<string[]>([])
const manualMode = ref(false)
const schemaAuswahl = computed(() => {
  if (manualMode.value) return ANDERE
  return schemata.value.includes(form.value.schema) ? form.value.schema : ''
})

function onSchemaAuswahl(wert: string) {
  if (wert === ANDERE) {
    manualMode.value = true
    form.value.schema = ''
  } else {
    manualMode.value = false
    form.value.schema = wert
  }
}

let debounceTimer: ReturnType<typeof setTimeout> | undefined
let abortController: AbortController | undefined

function ladeAbbrechen() {
  clearTimeout(debounceTimer)
  abortController?.abort()
  abortController = undefined
}

watch(() => form.value.baseUrl, (url) => {
  ladeAbbrechen()
  schemata.value = []
  manualMode.value = false
  if (!url.trim()) return
  debounceTimer = setTimeout(async () => {
    const controller = new AbortController()
    abortController = controller
    const liste = await fetchSchemaList(url, TRUST_SELF_SIGNED, controller.signal)
    if (controller.signal.aborted) return
    schemata.value = liste
    // Vorbelegter Wert fehlt in der Liste: "Andere …" wählen, Wert bleibt im Textfeld
    if (liste.length > 0 && form.value.schema && !liste.includes(form.value.schema)) manualMode.value = true
  }, 600)
}, { immediate: true })

onBeforeUnmount(ladeAbbrechen)

const loading = ref(false)
const fehler = ref('')

function ohneVerbindung() {
  auth.arbeitenOhneVerbindung()
  router.push({ name: 'dashboard' })
}

async function handleConnect() {
  fehler.value = ''
  loading.value = true
  try {
    await auth.connect(form.value)
    speichereVerbindung(form.value.baseUrl, form.value.schema)
    // Einstellungen und Abrechnungsdaten vom SVWS-Server laden; Fehler zeigt die Statusanzeige, die Arbeit bleibt lokal möglich
    await sync.start()
    router.push({ name: 'dashboard' })
  } catch (e) {
    fehler.value = 'Verbindung fehlgeschlagen. Bitte URL, Schema und Zugangsdaten prüfen.'
  } finally {
    loading.value = false
  }
}
</script>

<style scoped>
.connect-wrapper {
  min-height: 100vh;
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.75rem;
}

.connect-theme {
  position: absolute;
  top: 1rem;
  right: 1rem;
}

.connect-card {
  background: var(--surface);
  border: 1px solid var(--app-border);
  border-radius: 12px;
  padding: 2.5rem;
  width: 100%;
  max-width: 420px;
  box-shadow: 0 4px 24px rgba(0, 0, 0, 0.08);
}

h1 {
  margin: 0 0 0.1rem;
  font-size: 1.75rem;
  color: var(--accent);
  text-align: center;
}

.version {
  margin: 0 0 0.5rem;
  font-size: 0.75rem;
  color: var(--app-ink);
  opacity: 0.5;
  text-align: center;
}

.subtitle {
  margin: 0 0 2rem;
  color: var(--app-ink);
  opacity: 0.7;
  text-align: center;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  margin-bottom: 1.25rem;
}

.field label {
  font-size: 0.875rem;
  font-weight: 500;
}

.offline-btn {
  margin-top: 0.5rem;
}

.select-wrap {
  position: relative;
}

.schema-select {
  width: 100%;
  appearance: none;
  padding-right: 2.25rem;
  cursor: pointer;
}

.select-icon {
  position: absolute;
  right: 0.75rem;
  top: 50%;
  transform: translateY(-50%);
  font-size: 0.8rem;
  pointer-events: none;
  opacity: 0.7;
}

.field :deep(input),
.field :deep(.p-password) {
  width: 100%;
}
</style>
