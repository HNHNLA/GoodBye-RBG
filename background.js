let sandboxFrame = null;
let modelPayloadTask = null;

function modelPayload() {
    if (!modelPayloadTask) {
        modelPayloadTask = (async () => {
            const modelResponse = await fetch(chrome.runtime.getURL("model/model.json"));
            const metadataResponse = await fetch(chrome.runtime.getURL("model/metadata.json"));
            const weightResponse = await fetch(chrome.runtime.getURL("model/weights.bin"));
            const model = await modelResponse.json();
            const metadata = await metadataResponse.json();

            return {
                modelTopology: model.modelTopology,
                weightSpecs: model.weightsManifest[0].weights,
                weightData: await weightResponse.arrayBuffer(),
                labels: metadata.labels || []
            };
        })().catch(err => {
            modelPayloadTask = null;
            throw err;
        });
    }

    return modelPayloadTask;
}

function framePredict(dataUrl) {
    const requestId = Math.random().toString(36).slice(2);

    return new Promise((resolve, reject) => {
        function ready() {
            function onMessage(event) {
                const data = event.data;

                if (!data || data.type !== "rbg-scores" || data.requestId !== requestId) {
                    return;
                }

                window.removeEventListener("message", onMessage);
                resolve(data);
            }

            window.addEventListener("message", onMessage);
            modelPayload().then(payload => {
                sandboxFrame.contentWindow.postMessage({
                    type: "rbg-predict",
                    requestId,
                    dataUrl,
                    modelTopology: payload.modelTopology,
                    weightSpecs: payload.weightSpecs,
                    weightData: payload.weightData,
                    labels: payload.labels
                }, "*");
            }).catch(err => {
                window.removeEventListener("message", onMessage);
                reject(err);
            });
        }

        if (sandboxFrame && sandboxFrame.contentWindow) {
            ready();
            return;
        }

        sandboxFrame = document.createElement("iframe");
        sandboxFrame.hidden = true;
        sandboxFrame.src = chrome.runtime.getURL("sandbox.html");
        sandboxFrame.onload = ready;
        sandboxFrame.onerror = () => reject(new Error("AI 샌드박스를 열지 못했습니다."));
        (document.body || document.documentElement).appendChild(sandboxFrame);
    });
}

async function ensureOffscreen() {
    const contexts = await chrome.runtime.getContexts({
        contextTypes: ["OFFSCREEN_DOCUMENT"]
    });

    if (contexts.length > 0) {
        return;
    }

    await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: ["IFRAME_SCRIPTING"],
        justification: "Run the local shorts image model in a sandboxed frame."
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

    if (typeof document !== "undefined") {
        framePredict(message.dataUrl).then(respond).catch(err => {
            sendResponse({ scores: [], labels: [], error: String(err) });
        });
        return true;
    }

    ensureOffscreen().then(() => {
        return chrome.runtime.sendMessage({
            type: "rbg-predict-sandbox",
            dataUrl: message.dataUrl
        });
    }).then(result => {
        sendResponse(result || { scores: [], labels: [], error: "AI 판별 응답이 없습니다." });
    }).catch(err => {
        sendResponse({ scores: [], labels: [], error: String(err) });
    });

    return true;
});
