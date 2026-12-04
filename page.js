(() => {
    "use strict";

    let lastVideoId = "";
    let lastRunAt = 0;

    function signalValue(value) {
        if (typeof value !== "function") {
            return value;
        }

        try {
            return value();
        } catch (err) {
            return null;
        }
    }

    function isDontRecommendChannel(text) {
        const compactText = String(text || "")
            .trim()
            .toLowerCase()
            .replace(/['’]/g, "")
            .replace(/\s+/g, "");

        if (!compactText || compactText.includes("게시물") || compactText.includes("posts")) {
            return false;
        }

        return [
            "채널추천안함",
            "dontrecommendchannel",
            "dontrecommendthischannel",
            "donotrecommendchannel",
            "donotrecommendthischannel"
        ].some(label => compactText.includes(label));
    }

    function findFeedbackCommand(root) {
        const seen = new Set();
        const stack = [root];
        let steps = 0;

        while (stack.length && steps < 4000) {
            const value = stack.pop();

            steps += 1;

            if (!value || typeof value !== "object" || seen.has(value) || value.nodeType) {
                continue;
            }

            seen.add(value);

            const title = value.title && typeof value.title === "object"
                ? value.title.content
                : value.title;
            const command = value.rendererContext?.commandContext?.onTap?.innertubeCommand;

            if (
                typeof title === "string" &&
                isDontRecommendChannel(title) &&
                command?.feedbackEndpoint
            ) {
                return command;
            }

            if (Array.isArray(value)) {
                for (let index = value.length - 1; index >= 0; index -= 1) {
                    stack.push(value[index]);
                }

                continue;
            }

            for (const key of Object.keys(value)) {
                stack.push(value[key]);
            }
        }

        return null;
    }

    function visibleReel() {
        return [...document.querySelectorAll("ytd-reel-video-renderer")].find(reel => {
            const rect = reel.getBoundingClientRect();

            return rect.width > 50 && rect.bottom > 0 && rect.top < window.innerHeight;
        }) || null;
    }

    function run() {
        const videoId = (location.pathname.match(/\/shorts\/([\w-]{6,})/) || [])[1] || "";

        if (videoId && videoId === lastVideoId && Date.now() - lastRunAt < 5000) {
            document.documentElement.dataset.rbgResult = "ok";
            return;
        }

        const reel = visibleReel();
        const hosts = reel ? [reel, ...reel.querySelectorAll("ytd-shorts-player-controls")] : [];

        for (const host of hosts) {
            const candidates = [
                host.menuButtonViewModel,
                host.rawProps?.menuButtonViewModel,
                host.componentProps?.menuButtonViewModel
            ];

            for (const candidate of candidates) {
                const command = findFeedbackCommand(signalValue(candidate));

                if (!command) {
                    continue;
                }

                const app = document.querySelector("ytd-app");

                if (!app || typeof app.handleCommandWithCommandHandler !== "function") {
                    document.documentElement.dataset.rbgResult = "no-app";
                    return;
                }

                app.handleCommandWithCommandHandler(command, host);
                lastVideoId = videoId;
                lastRunAt = Date.now();
                document.documentElement.dataset.rbgResult = "ok";
                return;
            }
        }

        document.documentElement.dataset.rbgResult = "miss";
    }

    window.__rbgRunFeedback = run;
    document.addEventListener("rbg-run-feedback", run);
})();
