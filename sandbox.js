let modelTask = null;

function loadModel(payload) {
    if (!modelTask) {
        modelTask = tf.loadLayersModel(tf.io.fromMemory({
            modelTopology: payload.modelTopology,
            weightSpecs: payload.weightSpecs,
            weightData: payload.weightData
        })).then(model => {
            return {
                model,
                labels: payload.labels || []
            };
        }).catch(err => {
            modelTask = null;
            throw err;
        });
    }

    return modelTask;
}

function loadImage(url) {
    return new Promise((resolve, reject) => {
        const image = new Image();

        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("판별 이미지를 읽지 못했습니다."));
        image.src = url;
    });
}

window.addEventListener("message", async (event) => {
    const data = event.data;

    if (!data || data.type !== "rbg-predict") {
        return;
    }

    try {
        const bundle = await loadModel(data);
        const image = await loadImage(data.dataUrl);
        const scoresTensor = tf.tidy(() => {
            const pixels = tf.browser.fromPixels(image);
            const batched = pixels.expandDims(0).toFloat().div(127).sub(1);

            return bundle.model.predict(batched);
        });
        const scores = Array.from(await scoresTensor.data());

        scoresTensor.dispose();
        event.source.postMessage({
            type: "rbg-scores",
            requestId: data.requestId,
            scores,
            labels: bundle.labels
        }, "*");
    } catch (err) {
        event.source.postMessage({
            type: "rbg-scores",
            requestId: data.requestId,
            error: String(err)
        }, "*");
    }
});
