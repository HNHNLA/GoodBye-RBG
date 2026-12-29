(() => {
    "use strict";

    let lastVideoId = "";
    let lastRunAt = 0;
    let lastHomeVideoId = "";
    let lastHomeRunAt = 0;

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
            const data = signalValue(host.data);
            const candidates = [
                host.menuButtonViewModel,
                host.rawProps?.menuButtonViewModel,
                host.componentProps?.menuButtonViewModel,
                data?.reelPlayerOverlayRenderer,
                data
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

    function pushModel(roots, value) {
        const unwrapped = signalValue(value);

        if (!unwrapped || typeof unwrapped !== "object" || unwrapped.nodeType) {
            return;
        }

        roots.push(unwrapped);
    }

    function homeCard(videoId) {
        const pattern = new RegExp("[?&]v=" + videoId + "(?:&|$)");

        return [...document.querySelectorAll("ytd-rich-item-renderer, yt-lockup-view-model")].find(card => {
            const links = [...card.querySelectorAll("a[href]")];
            const hrefs = links.map(link => link.getAttribute("href") || "");

            if (hrefs.some(href => href.includes("/shorts/"))) {
                return false;
            }

            return hrefs.some(href => pattern.test(href));
        }) || null;
    }

    function runHome() {
        const videoId = document.documentElement.dataset.rbgTarget || "";

        if (!videoId || location.pathname !== "/") {
            document.documentElement.dataset.rbgResult = "miss";
            return;
        }

        if (videoId === lastHomeVideoId && Date.now() - lastHomeRunAt < 5000) {
            document.documentElement.dataset.rbgResult = "ok";
            return;
        }

        const card = homeCard(videoId);

        if (!card) {
            document.documentElement.dataset.rbgResult = "miss";
            return;
        }

        const lockup = card.matches("yt-lockup-view-model")
            ? card
            : card.querySelector("yt-lockup-view-model");
        const roots = [];
        const richData = signalValue(card.data);
        const rawProps = signalValue(lockup?.rawProps);
        const componentProps = signalValue(lockup?.componentProps);

        pushModel(roots, richData);
        pushModel(roots, richData?.content);
        pushModel(roots, rawProps);
        pushModel(roots, rawProps?.data);
        pushModel(roots, componentProps);
        pushModel(roots, componentProps?.data);

        for (const button of card.querySelectorAll("button-view-model")) {
            pushModel(roots, button.data);
        }

        for (const root of roots) {
            const command = findFeedbackCommand(root);

            if (!command) {
                continue;
            }

            const app = document.querySelector("ytd-app");

            if (!app || typeof app.handleCommandWithCommandHandler !== "function") {
                document.documentElement.dataset.rbgResult = "no-app";
                return;
            }

            app.handleCommandWithCommandHandler(command, lockup || card);
            lastHomeVideoId = videoId;
            lastHomeRunAt = Date.now();
            document.documentElement.dataset.rbgResult = "ok";
            return;
        }

        document.documentElement.dataset.rbgResult = "miss";
    }

    function collectHandles(root, handles) {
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

            const base = value.browseEndpoint?.canonicalBaseUrl;

            if (typeof base === "string" && base.startsWith("/@")) {
                handles.add(base.slice(1));
            }

            for (const key of Object.keys(value)) {
                if (key !== "menuButton") {
                    stack.push(value[key]);
                }
            }
        }
    }

    function readHomeHandles() {
        const videoId = document.documentElement.dataset.rbgTarget || "";
        const handles = new Set();
        const card = videoId ? homeCard(videoId) : null;

        if (card) {
            const lockup = card.matches("yt-lockup-view-model")
                ? card
                : card.querySelector("yt-lockup-view-model");
            const richData = signalValue(card.data);
            const data = signalValue(signalValue(lockup?.componentProps)?.data) ||
                signalValue(signalValue(lockup?.rawProps)?.data) ||
                richData?.content?.lockupViewModel;

            if (data?.metadata && (!data.contentId || data.contentId === videoId)) {
                collectHandles(data.metadata, handles);
            } else if (richData?.content?.videoRenderer?.videoId === videoId) {
                collectHandles(richData.content.videoRenderer.ownerText, handles);
            }
        }

        document.documentElement.dataset.rbgHandles = [...handles].join(" ");
    }

    window.__rbgReadHomeHandles = readHomeHandles;
    document.addEventListener("rbg-read-home-handles", readHomeHandles);
    window.__rbgRunFeedback = run;
    window.__rbgRunHomeFeedback = runHome;
    document.addEventListener("rbg-run-feedback", run);
    document.addEventListener("rbg-run-home-feedback", runHome);
})();
