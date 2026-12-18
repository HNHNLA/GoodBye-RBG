const frame = document.getElementById("sandbox");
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

function predict(dataUrl) {
    const requestId = Math.random().toString(36).slice(2);

    return new Promise(resolve => {
        function onMessage(event) {
            const data = event.data;

            if (!data || data.type !== "rbg-scores" || data.requestId !== requestId) {
                return;
            }

            window.removeEventListener("message", onMessage);
            resolve(data);
        }

        window.addEventListener("message", onMessage);
        sandboxReady().then(() => modelPayload()).then(payload => {
            frame.contentWindow.postMessage({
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
            resolve({ error: String(err) });
        });
    });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || message.type !== "rbg-predict-sandbox") {
        return;
    }

    predict(message.dataUrl).then(result => {
        sendResponse(result);
    });

    return true;
});
