let sandboxFrame = null;
let sandboxFrameTask = null;
let offscreenTask = null;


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

async function thumbnailDataUrl(videoId) {
    if (!/^[\w-]{6,}$/.test(videoId || "")) {
        throw new Error("영상 ID가 올바르지 않습니다.");
    }

    const response = await fetch(`https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`, {
        credentials: "omit",
        signal: AbortSignal.timeout(10000)
    });

    if (!response.ok) {
        throw new Error(`썸네일을 불러오지 못했습니다. (${response.status})`);
    }

    const bitmap = await createImageBitmap(await response.blob());
    const side = Math.min(bitmap.width, bitmap.height);
    const canvas = new OffscreenCanvas(224, 224);

    canvas.getContext("2d").drawImage(
        bitmap,
        (bitmap.width - side) / 2,
        (bitmap.height - side) / 2,
        side,
        side,
        0,
        0,
        224,
        224
    );
    bitmap.close();

    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
    let binary = "";

    for (let index = 0; index < bytes.length; index += 8192) {
        binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
    }

    return "data:image/png;base64," + btoa(binary);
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

function ensureSandboxFrame() {
    if (!sandboxFrameTask) {
        sandboxFrameTask = new Promise((resolve, reject) => {
            sandboxFrame = document.createElement("iframe");
            sandboxFrame.hidden = true;
            sandboxFrame.src = chrome.runtime.getURL("sandbox.html");
            sandboxFrame.onload = () => resolve();
            sandboxFrame.onerror = () => {
                sandboxFrameTask = null;
                reject(new Error("AI 샌드박스를 열지 못했습니다."));
            };
            (document.body || document.documentElement).appendChild(sandboxFrame);
        });
    }

    return sandboxFrameTask;
}

function framePredict(modelKey, dataUrl) {
    const requestId = Math.random().toString(36).slice(2);

    return new Promise((resolve, reject) => {
        function ready() {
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
            ensureSandboxFrame().then(() => sendPredict(sandboxFrame, requestId, modelKey, dataUrl)).catch(err => {
                window.removeEventListener("message", onMessage);
                reject(err);
            });
        }

        ready();
    });
}

function ensureOffscreen() {
    if (!offscreenTask) {
        offscreenTask = createOffscreen().finally(() => {
            offscreenTask = null;
        });
    }

    return offscreenTask;
}

async function createOffscreen() {
    const contexts = await chrome.runtime.getContexts({
        contextTypes: ["OFFSCREEN_DOCUMENT"]
    });

    if (contexts.length > 0) {
        return;
    }

    await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: ["IFRAME_SCRIPTING"],
        justification: "Run the local image models in a sandboxed frame."
    });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || message.type === "rbg-predict-sandbox") {
        return;
    }

    if (message.type !== "rbg-predict") {
        return;
    }

    const respond = (result) => {
        sendResponse({
            scores: result.scores || [],
            labels: result.labels || [],
            error: result.error || ""
        });
    };

    const modelKey = message.model === "longform" ? "longform" : "shorts";

    const picture = modelKey === "longform"
        ? thumbnailDataUrl(message.videoId)
        : Promise.resolve(message.dataUrl);

    if (typeof document !== "undefined") {
        picture.then(dataUrl => framePredict(modelKey, dataUrl)).then(respond).catch(err => {
            sendResponse({ scores: [], labels: [], error: String(err) });
        });
        return true;
    }

    Promise.all([ensureOffscreen(), picture]).then(([, dataUrl]) => {
        return chrome.runtime.sendMessage({
            type: "rbg-predict-sandbox",
            model: modelKey,
            dataUrl
        });
    }).then(result => {
        sendResponse(result || { scores: [], labels: [], error: "AI 판별 응답이 없습니다." });
    }).catch(err => {
        sendResponse({ scores: [], labels: [], error: String(err) });
    });

    return true;
});
