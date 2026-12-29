const frame = document.getElementById("sandbox");

const MODEL_DIRS = {
    shorts: "model/shorts",
    longform: "model/longform"
};
const modelPayloadTasks = new Map();
const sentModels = new Set();

async function fetchModelFile(path) {
    const response = await fetch(chrome.runtime.getURL(path));

    if (!response.ok) {
        throw new Error(`AI 모델 파일을 읽지 못했습니다: ${path}`);
    }

    return response;
}

function modelPayload(modelKey) {
    if (!modelPayloadTasks.has(modelKey)) {
        const dir = MODEL_DIRS[modelKey];

        modelPayloadTasks.set(modelKey, (async () => {
            const model = await (await fetchModelFile(`${dir}/model.json`)).json();
            const metadata = await (await fetchModelFile(`${dir}/metadata.json`)).json();
            const weightData = await (await fetchModelFile(`${dir}/weights.bin`)).arrayBuffer();

            return {
                modelTopology: model.modelTopology,
                weightSpecs: model.weightsManifest.flatMap(group => group.weights),
                weightData,
                labels: metadata.labels || []
            };
        })().catch(err => {
            modelPayloadTasks.delete(modelKey);
            throw err;
        }));
    }

    return modelPayloadTasks.get(modelKey);
}

async function sendPredict(frame, requestId, modelKey, dataUrl) {
    const payload = sentModels.has(modelKey) ? {} : await modelPayload(modelKey);

    frame.contentWindow.postMessage({
        ...payload,
        type: "rbg-predict",
        requestId,
        modelKey,
        dataUrl
    }, "*");
}

function noteResult(modelKey, data) {
    if (data.error) {
        sentModels.delete(modelKey);
    } else {
        sentModels.add(modelKey);
    }
}

const sandboxReadyPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
        reject(new Error("AI 샌드박스를 열지 못했습니다."));
    }, 20000);

    function done() {
        clearTimeout(timer);
        frame.dataset.loaded = "1";
        resolve();
    }

    if (frame.dataset.loaded === "1") {
        done();
        return;
    }

    frame.addEventListener("load", done, { once: true });
});

function sandboxReady() {
    return sandboxReadyPromise;
}

function predict(modelKey, dataUrl) {
    const requestId = Math.random().toString(36).slice(2);

    return new Promise(resolve => {
        function onMessage(event) {
            const data = event.data;

            if (!data || data.type !== "rbg-scores" || data.requestId !== requestId) {
                return;
            }

            window.removeEventListener("message", onMessage);
            noteResult(modelKey, data);
            resolve(data);
        }

        window.addEventListener("message", onMessage);
        sandboxReady().then(() => sendPredict(frame, requestId, modelKey, dataUrl)).catch(err => {
            window.removeEventListener("message", onMessage);
            resolve({ error: String(err) });
        });
    });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || message.type !== "rbg-predict-sandbox") {
        return;
    }

    predict(message.model === "longform" ? "longform" : "shorts", message.dataUrl).then(result => {
        sendResponse(result);
    });

    return true;
});
