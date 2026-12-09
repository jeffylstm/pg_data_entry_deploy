import { DEFAULT_SAMPLE_MINUTES } from "./schedule.js";
const DATABASE_NAME = "pg-data-entry";
const DATABASE_VERSION = 2;
const EXPERIMENTS_STORE = "experiments";
const SETTINGS_STORE = "settings";
let databasePromise;
function openDatabase() {
    if (databasePromise) {
        return databasePromise;
    }
    // IndexedDB is built into the browser; this database stays in this browser profile.
    databasePromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
        request.onupgradeneeded = (event) => {
            const database = request.result;
            if (database.objectStoreNames.contains(EXPERIMENTS_STORE) && event.oldVersion < DATABASE_VERSION) {
                database.deleteObjectStore(EXPERIMENTS_STORE);
            }
            if (!database.objectStoreNames.contains(EXPERIMENTS_STORE)) {
                database.createObjectStore(EXPERIMENTS_STORE, { keyPath: "id" });
            }
            if (!database.objectStoreNames.contains(SETTINGS_STORE)) {
                database.createObjectStore(SETTINGS_STORE, { keyPath: "key" });
            }
        };
        request.onsuccess = () => {
            const database = request.result;
            database.onversionchange = () => database.close();
            resolve(database);
        };
        request.onerror = () => reject(request.error ?? new Error("Could not open the local database."));
        request.onblocked = () => reject(new Error("The local database is blocked by another open tab."));
    });
    return databasePromise;
}
export async function getExperiments() {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
        const request = database.transaction(EXPERIMENTS_STORE, "readonly")
            .objectStore(EXPERIMENTS_STORE)
            .getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("Could not read saved experiments."));
    });
}
export async function putExperiment(experiment) {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
        const transaction = database.transaction(EXPERIMENTS_STORE, "readwrite");
        transaction.objectStore(EXPERIMENTS_STORE).put(experiment);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error("Could not save the experiment."));
        transaction.onabort = () => reject(transaction.error ?? new Error("Saving the experiment was cancelled."));
    });
}
export async function deleteExperiment(id) {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
        const transaction = database.transaction(EXPERIMENTS_STORE, "readwrite");
        transaction.objectStore(EXPERIMENTS_STORE).delete(id);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error("Could not delete the experiment."));
        transaction.onabort = () => reject(transaction.error ?? new Error("Deleting the experiment was cancelled."));
    });
}
export async function getSettings() {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
        const request = database.transaction(SETTINGS_STORE, "readonly")
            .objectStore(SETTINGS_STORE)
            .get("lists");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("Could not read the saved lists."));
    });
}
export async function putSettings(settings) {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
        const transaction = database.transaction(SETTINGS_STORE, "readwrite");
        transaction.objectStore(SETTINGS_STORE).put(settings);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error("Could not save the lists."));
        transaction.onabort = () => reject(transaction.error ?? new Error("Saving the lists was cancelled."));
    });
}
export async function seedExampleIfNew(experiments, settings) {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
        const transaction = database.transaction([EXPERIMENTS_STORE, SETTINGS_STORE], "readwrite");
        const experimentStore = transaction.objectStore(EXPERIMENTS_STORE);
        const settingsStore = transaction.objectStore(SETTINGS_STORE);
        const countRequest = experimentStore.count();
        const settingsRequest = settingsStore.get("lists");
        let count;
        let settingsRead = false;
        let existingSettings;
        function seedWhenReady() {
            if (count === undefined || !settingsRead)
                return;
            if (count === 0 && !existingSettings) {
                for (const experiment of experiments)
                    experimentStore.add(experiment);
                settingsStore.put(settings);
            }
        }
        countRequest.onsuccess = () => {
            count = countRequest.result;
            seedWhenReady();
        };
        settingsRequest.onsuccess = () => {
            existingSettings = settingsRequest.result;
            settingsRead = true;
            seedWhenReady();
        };
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error("Could not save the example experiment."));
        transaction.onabort = () => reject(transaction.error ?? new Error("Adding the example experiment was cancelled."));
    });
}
export async function importBackup(backup) {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
        // Both stores are updated together, so an import cannot leave a partial database.
        const transaction = database.transaction([EXPERIMENTS_STORE, SETTINGS_STORE], "readwrite");
        const experimentStore = transaction.objectStore(EXPERIMENTS_STORE);
        const settingsStore = transaction.objectStore(SETTINGS_STORE);
        const experimentsRequest = experimentStore.getAllKeys();
        const settingsRequest = settingsStore.get("lists");
        let imported = 0;
        let skipped = 0;
        let existingIds;
        let currentSettings;
        let settingsRead = false;
        function mergeWhenReady() {
            if (!existingIds || !settingsRead)
                return;
            for (const experiment of backup.experiments) {
                if (existingIds.has(experiment.id)) {
                    skipped++;
                }
                else {
                    experimentStore.add(experiment);
                    existingIds.add(experiment.id);
                    imported++;
                }
            }
            settingsStore.put({
                key: "lists",
                exposureTypes: [...new Set([...(currentSettings?.exposureTypes ?? []), ...backup.settings.exposureTypes])],
                mosquitoTypes: [...new Set([...(currentSettings?.mosquitoTypes ?? []), ...backup.settings.mosquitoTypes])],
                sampleMinutes: currentSettings?.sampleMinutes ?? backup.settings.sampleMinutes ?? DEFAULT_SAMPLE_MINUTES,
            });
        }
        experimentsRequest.onsuccess = () => {
            existingIds = new Set(experimentsRequest.result);
            mergeWhenReady();
        };
        settingsRequest.onsuccess = () => {
            currentSettings = settingsRequest.result;
            settingsRead = true;
            mergeWhenReady();
        };
        transaction.oncomplete = () => resolve({ imported, skipped });
        transaction.onerror = () => reject(transaction.error ?? new Error("Could not import the backup."));
        transaction.onabort = () => reject(transaction.error ?? new Error("Import was cancelled; no changes were saved."));
    });
}
