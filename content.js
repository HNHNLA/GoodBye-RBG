(() => {
    "use strict";

    const CONFIG = RBG_CONFIG;

    // 유튜브 영상 카드 선택자
    const CARD_SELECTOR = [
        "ytd-rich-item-renderer",
        "ytd-video-renderer",
        "ytd-grid-video-renderer",
        "ytd-compact-video-renderer",
        "ytd-reel-item-renderer",
        "yt-lockup-view-model",
        "ytm-shorts-lockup-view-model",
        "ytd-reel-video-renderer"
    ].join(",");

    // 데이터베이스
    let blacklistTags = [];
    let similarTagStems = [];
    let blacklistHandles = [];
    let whitelistHandles = [];

    let initialized = false;
    let scanRunning = false;
    let scanRequested = false;
    let scanScheduled = false;

    function readLogging() {
        const value = CONFIG.LOGGING;

        if (value === true || value === 0.5 || value === false) {
            return value;
        }

        return 0.5;
    }

    const LOGGING = readLogging();

    function log(...args) {
        if (LOGGING !== true) {
            return;
        }

        console.log("[Goodbye RBG]", ...args);
    }

    function blockLog(message, detail) {
        if (LOGGING === false) {
            return;
        }

        if (detail == null) {
            console.log("[Goodbye RBG]", message);
            return;
        }

        if (LOGGING !== true) {
            if (typeof detail !== "object") {
                console.log("[Goodbye RBG]", message);
                return;
            }

            const rest = { ...detail };
            delete rest.channel;
            delete rest.handle;
            console.log("[Goodbye RBG]", message, rest);
            return;
        }

        console.log("[Goodbye RBG]", message, detail);
    }

    function error(...args) {
        if (LOGGING === false) {
            return;
        }

        console.error("[Goodbye RBG]", ...args);
    }

    // 문자열 정규화
    function normalize(value) {
        return String(value || "")
            .trim()
            .toLowerCase();
    }

    // 채널 핸들 정규화
    function normalizeHandle(handle) {
        return normalize(handle)
            .replace(/^\/@/, "")
            .replace(/^@/, "");
    }

    // 확장 프로그램 내부 JSON 파일 읽기
    async function loadDatabase(path) {
        const url = chrome.runtime.getURL(path);

        const response = await fetch(url, {
            cache: "no-store"
        });

        if (!response.ok) {
            throw new Error(
                `데이터베이스 로딩 실패: ${path} (${response.status})`
            );
        }

        return await response.json();
    }

    // 블랙리스트, 화이트리스트 로드
    async function initializeDatabase() {
        try {
            const [
                blacklist,
                similarTags,
                blockedChannelsDb,
                whitelist
            ] = await Promise.all([
                loadDatabase(CONFIG.BLACKLIST_TAGS),
                loadDatabase(CONFIG.SIMILAR_BLACKLIST_TAGS),
                loadDatabase(CONFIG.BLACKLIST_HANDLES),
                loadDatabase(CONFIG.WHITELIST_HANDLES)
            ]);

            // 데이터 형식 검증
            if (
                !blacklist ||
                !Array.isArray(blacklist.tags) ||
                !similarTags ||
                !Array.isArray(similarTags.tags) ||
                !blockedChannelsDb ||
                !Array.isArray(blockedChannelsDb.channels) ||
                !whitelist ||
                !Array.isArray(whitelist.channels)
            ) {
                throw new Error(
                    "데이터베이스 JSON 형식이 올바르지 않습니다."
                );
            }

            // 해시태그 블랙리스트 로딩
            blacklistTags = blacklist.tags
                .filter(item =>
                    typeof item === "string" &&
                    item.trim().length > 0
                )
                .map(normalize);

            similarTagStems = similarTags.tags
                .filter(item =>
                    typeof item === "string" &&
                    item.trim().length > 0
                )
                .map(item => normalize(item).replace(/^#/, ""))
                .filter(item => item.endsWith("-") && item.length > 1)
                .map(item => item.slice(0, -1));

            // 블랙리스트 로드
            blacklistHandles = blockedChannelsDb.channels
                .filter(item =>
                    typeof item === "string" &&
                    item.trim().length > 0
                )
                .map(normalizeHandle);

            // 화이트리스트 로드
            whitelistHandles = whitelist.channels
                .filter(item =>
                    typeof item === "string" &&
                    item.trim().length > 0
                )
                .map(normalizeHandle);

            initialized = true;

            log("데이터베이스 로딩 완료", {
                blacklistTagCount: blacklistTags.length,
                similarTagCount: similarTagStems.length,
                blacklistChannelCount: blacklistHandles.length,
                whitelistChannelCount: whitelistHandles.length
            });

            scheduleScan();

        } catch (err) {
            initialized = false;

            error(
                "데이터베이스 초기화 실패. 필터링을 중단합니다.",
                err
            );
        }
    }

    // 화이트리스트 체크
    function isWhitelisted(handle) {
        const normalized = normalizeHandle(handle);

        return whitelistHandles.includes(normalized);
    }
    
    // 블랙리스트 체크
    function isBlacklisted(handle) {
        const normalized = normalizeHandle(handle);

        return blacklistHandles.includes(normalized);
    }

    function readDone() {
        try {
            const stored = JSON.parse(sessionStorage.getItem("rbg-done") || "[]");

            return new Set(Array.isArray(stored) ? stored : []);
        } catch (err) {
            return new Set();
        }
    }

    function rememberDone(id) {
        if (!id) {
            return;
        }

        const done = readDone();

        done.add(id);
        sessionStorage.setItem("rbg-done", JSON.stringify([...done]));
    }

    function videoIdFrom(card) {
        for (const link of queryAllDeep(card, "a[href]")) {
            const href = link.getAttribute("href") || "";
            const match = href.match(/\/shorts\/([\w-]{6,})/) || href.match(/[?&]v=([\w-]{6,})/);

            if (match) {
                return match[1];
            }
        }

        if (!card.matches?.("ytd-reel-video-renderer")) {
            return "";
        }

        const rect = card.getBoundingClientRect();
        const visible = rect.width > 0 && rect.bottom > 0 && rect.top < window.innerHeight;

        if (!visible) {
            return "";
        }

        const path = location.pathname.match(/\/shorts\/([\w-]{6,})/);

        return path ? path[1] : "";
    }

    function getChannelHandle(card) {
    const links = queryAllDeep(
        card,
        'a[href*="/@"]'
    );

    for (const link of links) {
        const href = link.getAttribute("href") || "";

        try {
            const pathname = new URL(href, location.origin).pathname;
            const match = pathname.match(/^\/@([^/?#]+)/);

            if (match) {
                return "@" + match[1];
            }
        } catch (err) {
        }
    }

    return null;
}

    const TITLE_SELECTOR = [
        "#video-title",
        "#video-title-link",
        "a#video-title",
        ".yt-lockup-metadata-view-model__title",
        ".yt-lockup-metadata-view-model-wiz__title",
        ".ytLockupMetadataViewModelTitle",
        "h3.shortsLockupViewModelHostMetadataTitle",
        "a.shortsLockupViewModelHostEndpoint",
        "yt-formatted-string#video-title",
        ".ytp-title-link",
        ".ytp-title-text"
    ].join(",");

    const DESCRIPTION_SELECTOR = [
        "#description",
        "#description-inline-expander",
        "#description-text",
        "#attributed-snippet-text",
        "ytd-text-inline-expander",
        "ytd-expandable-video-description-body-renderer",
        "ytd-structured-description-content-renderer",
        "yt-formatted-string#description",
        "ytd-reel-player-header-renderer"
    ].join(",");

    function appendHashtagSource(chunks, element) {
        chunks.push(
            element.getAttribute?.("title") || "",
            element.getAttribute?.("aria-label") || "",
            element.textContent || ""
        );
    }

    function collectHashtagSources(chunks, root, selector) {
        if (!root) {
            return;
        }

        if (root.matches?.(selector)) {
            appendHashtagSource(chunks, root);
        }

        for (const element of queryAllDeep(root, selector)) {
            appendHashtagSource(chunks, element);
        }
    }

    function isCurrentVideo(card) {
        const pathId = (location.pathname.match(/\/shorts\/([\w-]{6,})/) || [])[1];
        const watchId = new URLSearchParams(location.search).get("v");
        const currentId = pathId || watchId;

        if (!currentId) {
            return false;
        }

        const cardId = videoIdFrom(card);

        if (cardId) {
            return cardId === currentId;
        }

        if (!card.matches?.("ytd-reel-video-renderer")) {
            return false;
        }

        const rect = card.getBoundingClientRect();

        return rect.width > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
    }

    // 제목과 설명에서 해시태그 추출
    function extractHashtags(card) {
        const chunks = [];

        collectHashtagSources(chunks, card, TITLE_SELECTOR);
        collectHashtagSources(chunks, card, DESCRIPTION_SELECTOR);

        if (isCurrentVideo(card)) {
            const roots = document.querySelectorAll([
                "ytd-watch-metadata",
                "ytd-engagement-panel-section-list-renderer[target-id='engagement-panel-structured-description']"
            ].join(","));

            for (const root of roots) {
                collectHashtagSources(chunks, root, DESCRIPTION_SELECTOR);
            }
        }

        const hashtags = chunks.join("\n").match(
            /#[\p{L}\p{N}_]+/gu
        ) || [];

        return [...new Set(hashtags.map(normalize))];
    }

    function hashtagBody(hashtag) {
        return normalize(hashtag).replace(/^#/, "");
    }

    // 완전 일치 태그 및 비슷한 태그를 검사
    // 예를 들어 sim_bl_tag_db.json에 "#추천-"이 있다면 #추천, #추천추천추천, #추천떠라 등의 해시태그가 발견될 시 채널 추천 안함이 실행됩니다.
    function findBlacklistMatches(hashtags) {
        return hashtags.filter(hashtag => {
            const body = hashtagBody(hashtag);

            const exact = blacklistTags.some(blocked => {
                return hashtagBody(blocked) === body;
            });

            if (exact) {
                return true;
            }

            return similarTagStems.some(stem => body.startsWith(stem));
        });
    }

    // 요소 화면에 표시 확인
    function isVisible(element) {
        if (!element || !element.isConnected) {
            return false;
        }

        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();

        return (
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            rect.width > 0 &&
            rect.height > 0
        );
    }

    function delay(ms) {
        return new Promise(resolve => {
            setTimeout(resolve, ms);
        });
    }

    function nextFrame() {
        return new Promise(resolve => {
            requestAnimationFrame(() => resolve());
        });
    }

    function ensureRevealStyle() {
        if (document.getElementById("rbg-reveal-style")) {
            return;
        }

        const style = document.createElement("style");
        style.id = "rbg-reveal-style";
        style.textContent = [
            ".rbg-reveal ytd-menu-renderer,",
            ".rbg-reveal #menu,",
            ".rbg-reveal .ytLockupMetadataViewModelMenuButton,",
            ".rbg-reveal .yt-lockup-metadata-view-model__menu-button,",
            ".rbg-reveal .yt-lockup-metadata-view-model-wiz__menu-button,",
            ".rbg-reveal .shortsLockupViewModelHostOutsideMetadataMenu {",
            "  display: inline-flex !important;",
            "  opacity: 1 !important;",
            "  visibility: visible !important;",
            "  pointer-events: auto !important;",
            "}"
        ].join("\n");

        document.documentElement.appendChild(style);
    }

    function compact(value) {
        return normalize(value)
            .replace(/['’]/g, "")
            .replace(/\s+/g, "");
    }

    function queryAllDeep(root, selector) {
        const found = [];

        function visit(node) {
            if (!node || !node.querySelectorAll) {
                return;
            }

            found.push(...node.querySelectorAll(selector));

            for (const element of node.querySelectorAll("*")) {
                if (element.shadowRoot) {
                    visit(element.shadowRoot);
                }
            }
        }

        visit(root);

        if (root && root.shadowRoot) {
            visit(root.shadowRoot);
        }

        return found;
    }

    function clickableOf(element) {
        if (!element) {
            return null;
        }

        const shadowButton = element.shadowRoot?.querySelector(
            "button, [role='button'], #button"
        );

        if (shadowButton) {
            return shadowButton;
        }

        if (element.matches?.("button, [role='button'], [role='menuitem']")) {
            return element;
        }

        return element.querySelector?.("button, [role='button']") || element;
    }

    function press(element) {
        const target = clickableOf(element);

        if (!target) {
            return;
        }

        const rect = target.getBoundingClientRect();
        const point = {
            bubbles: true,
            cancelable: true,
            composed: true,
            view: window,
            clientX: rect.left + rect.width / 2,
            clientY: rect.top + rect.height / 2,
            button: 0,
            buttons: 1
        };

        const pointer = (type, buttons) => {
            target.dispatchEvent(new PointerEvent(type, {
                ...point,
                buttons,
                pointerId: 1,
                pointerType: "mouse",
                isPrimary: true
            }));
        };

        pointer("pointerover", 0);
        pointer("pointerdown", 1);
        target.dispatchEvent(new MouseEvent("mousedown", point));
        pointer("pointerup", 0);
        target.dispatchEvent(new MouseEvent("mouseup", {
            ...point,
            buttons: 0
        }));
        target.dispatchEvent(new MouseEvent("click", {
            ...point,
            buttons: 0,
            detail: 1
        }));
    }

    function dismissOpenMenu() {
        document.dispatchEvent(new KeyboardEvent("keydown", {
            key: "Escape",
            code: "Escape",
            keyCode: 27,
            which: 27,
            bubbles: true,
            cancelable: true,
            composed: true
        }));
    }

    // 더보기 버튼 찾기
    function findMoreButton(card) {
        const structural = [
            ".ytdShortsPlayerControlsMenuButton button",
            ".shortsLockupViewModelHostOutsideMetadataMenu button",
            ".ytLockupMetadataViewModelMenuButton button",
            ".yt-lockup-metadata-view-model-wiz__menu-button button",
            ".yt-lockup-metadata-view-model__menu-button button",
            "ytd-menu-renderer yt-icon-button",
            "ytd-menu-renderer button",
            "button[aria-haspopup='menu']",
            "yt-icon-button[aria-haspopup='menu']"
        ];

        for (const selector of structural) {
            for (const candidate of queryAllDeep(card, selector)) {
                const button = clickableOf(candidate);

                if (
                    button &&
                    !button.disabled &&
                    button.getAttribute("aria-disabled") !== "true" &&
                    isVisible(button)
                ) {
                    return button;
                }
            }
        }

        const labels = [
            "더보기",
            "작업 더보기",
            "작업 메뉴",
            "추가 작업",
            "옵션 더보기",
            "more actions",
            "more options",
            "action menu"
        ].map(compact);

        const buttons = queryAllDeep(
            card,
            [
                "button[aria-label]",
                "button[title]",
                "yt-icon-button[aria-label]",
                "yt-icon-button[title]",
                "[role='button'][aria-label]"
            ].join(",")
        );

        for (const button of buttons) {
            const label = compact(
                button.getAttribute("aria-label") ||
                button.getAttribute("title")
            );
            const ownText = compact(button.innerText || button.textContent);

            if (
                labels.some(item => label.includes(item)) &&
                ownText.length === 0
            ) {
                return clickableOf(button);
            }
        }

        return null;
    }

    function isDontRecommendChannel(text) {
        const compactText = compact(text);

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

    function popupRoots() {
        const hosts = document.querySelectorAll(
            [
                "ytd-popup-container",
                "tp-yt-iron-dropdown",
                "ytd-menu-popup-renderer",
                "yt-sheet-view-model",
                "yt-list-view-model",
                "yt-contextual-sheet-layout",
                ".ytContextualSheetLayoutContentContainer"
            ].join(",")
        );
        const roots = [];

        hosts.forEach(host => {
            roots.push(host);

            if (host.shadowRoot) {
                roots.push(host.shadowRoot);
            }
        });

        return roots;
    }

    // 채널 추천 안함 버튼 찾기
    function findBlockMenuItem() {
        const selectors = [
            "yt-list-item-view-model[role='menuitem']",
            "yt-list-item-view-model",
            "ytd-menu-service-item-renderer",
            "tp-yt-paper-item",
            "[role='menuitem']",
            "button"
        ].join(",");

        const seen = new Set();
        let best = null;
        let bestLength = Infinity;

        for (const root of popupRoots()) {
            for (const element of queryAllDeep(root, selectors)) {
                if (seen.has(element) || !isVisible(element)) {
                    continue;
                }

                seen.add(element);

                const text = [
                    element.getAttribute("aria-label"),
                    element.innerText,
                    element.textContent
                ].join(" ");

                if (!isDontRecommendChannel(text)) {
                    continue;
                }

                const length = compact(text).length;

                if (length > 0 && length < bestLength) {
                    best = element;
                    bestLength = length;
                }
            }
        }

        if (!best) {
            return null;
        }

        return best.closest(
            "yt-list-item-view-model, ytd-menu-service-item-renderer, tp-yt-paper-item, [role='menuitem']"
        ) || best;
    }

    // 메뉴가 나타날 때까지 대기
    function waitForMenu(timeout = CONFIG.MENU_TIMEOUT) {
        return new Promise(resolve => {
            let finished = false;
            let timer = 0;
            let poll = 0;
            let menuSeenAt = 0;

            const menuShellOpen = () => {
                return [...document.querySelectorAll(
                    "yt-contextual-sheet-layout, ytd-menu-popup-renderer"
                )].some(isVisible);
            };

            const check = () => {
                const item = findBlockMenuItem();

                if (item) {
                    finish(item);
                    return;
                }

                if (!menuShellOpen()) {
                    return;
                }

                if (!menuSeenAt) {
                    menuSeenAt = Date.now();
                }

                if (Date.now() - menuSeenAt > 400) {
                    finish(null);
                }
            };

            const finish = (result) => {
                if (finished) {
                    return;
                }

                finished = true;
                observer.disconnect();
                clearTimeout(timer);
                clearInterval(poll);
                resolve(result);
            };

            const observer = new MutationObserver(check);

            timer = setTimeout(() => {
                finish(null);
            }, timeout);

            observer.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: true,
                characterData: true
            });

            poll = setInterval(check, 50);
            check();
        });
    }

    function isHomePage() {
        return location.pathname === "/";
    }

    function isHomeLongForm(card) {
        if (!isHomePage()) {
            return false;
        }

        if (card.matches?.("ytm-shorts-lockup-view-model, ytd-reel-item-renderer, ytd-reel-video-renderer")) {
            return false;
        }

        let watch = false;
        let shorts = false;

        for (const link of queryAllDeep(card, "a[href]")) {
            const href = link.getAttribute("href") || "";

            if (href.includes("/shorts/")) {
                shorts = true;
            }

            if (/[?&]v=[\w-]{6,}/.test(href) && !href.includes("/shorts/")) {
                watch = true;
            }
        }

        return watch && !shorts;
    }

    function runHomeFeedback(videoId) {
        if (!videoId) {
            return false;
        }

        document.documentElement.dataset.rbgTarget = videoId;
        document.documentElement.dataset.rbgResult = "";

        try {
            const view = window.wrappedJSObject || window;

            if (typeof view.__rbgRunHomeFeedback === "function") {
                view.__rbgRunHomeFeedback();
            } else {
                document.dispatchEvent(new CustomEvent("rbg-run-home-feedback", {
                    bubbles: true
                }));
            }
        } catch (err) {
            document.dispatchEvent(new CustomEvent("rbg-run-home-feedback", {
                bubbles: true
            }));
        }

        return document.documentElement.dataset.rbgResult === "ok";
    }

    function runPlayerFeedback() {
        document.documentElement.dataset.rbgResult = "";

        try {
            const view = window.wrappedJSObject || window;

            if (typeof view.__rbgRunFeedback === "function") {
                view.__rbgRunFeedback();
            } else {
                document.dispatchEvent(new CustomEvent("rbg-run-feedback", {
                    bubbles: true
                }));
            }
        } catch (err) {
            document.dispatchEvent(new CustomEvent("rbg-run-feedback", {
                bubbles: true
            }));
        }

        return document.documentElement.dataset.rbgResult === "ok";
    }

    // 채널 추천 안함 실행
    // GoodBye RBG 1.0.0 만들때 이 로직을 GPT 병신새끼가 아무리 웹검색해서 최신 온클릭 구조 물어오라 해도 이미 수십번 갈엎 이전의 고인된 채널 추천 안함 온클릭 이벤트를 실행하는 코드만 뱉어서 GPT 버리고 커서로 1시간동안 프리미엄 주간풀 약 10%나 태워서 만듬 샤갈
    // TODO: 곧 온디바이스 기반 AI차단으로 차단 방식을 변경할것이다.
    async function blockChannel(card, handle, matches) {
        if (isHomePage()) {
            if (!isHomeLongForm(card)) {
                return false;
            }

            const ran = runHomeFeedback(videoIdFrom(card));

            blockLog(ran ? "채널 추천 안함 실행:" : "채널 추천 안함 실행 실패:", {
                channel: handle,
                matchedTags: matches
            });

            return ran;
        }

        if (card.matches?.("ytd-reel-video-renderer")) {
            const currentId = (location.pathname.match(/\/shorts\/([\w-]{6,})/) || [])[1];
            const cardId = videoIdFrom(card);
            const rect = card.getBoundingClientRect();
            const onScreen = rect.width > 0 && rect.bottom > 0 && rect.top < window.innerHeight;

            if (!currentId || (cardId && cardId !== currentId) || !onScreen) {
                return false;
            }

            const ran = runPlayerFeedback();

            blockLog(ran ? "채널 추천 안함 실행:" : "채널 추천 안함 실행 실패:", {
                channel: handle,
                matchedTags: matches
            });

            return ran;
        }

        if (card.matches?.("ytm-shorts-lockup-view-model")) {
            return false;
        }

        ensureRevealStyle();

        if (findBlockMenuItem()) {
            dismissOpenMenu();
            await delay(50);
        }

        card.classList.add("rbg-reveal");

        try {
            await nextFrame();

            const moreButton = findMoreButton(card);

            if (!moreButton) {
                blockLog("더보기 버튼을 찾지 못함:", handle);
                return false;
            }

            const rect = moreButton.getBoundingClientRect();
            const inView = (
                rect.width > 0 &&
                rect.bottom > 0 &&
                rect.top < window.innerHeight
            );

            if (!inView) {
                moreButton.scrollIntoView({
                    block: "center",
                    inline: "nearest"
                });
                await delay(80);
            }

            press(moreButton);

            const menuItem = await waitForMenu();

            if (!menuItem || !menuItem.isConnected) {
                blockLog("추천 안함 메뉴를 찾지 못함:", handle);
                dismissOpenMenu();
                return false;
            }

            press(menuItem);

            blockLog("추천 안함 메뉴 선택:", {
                channel: handle,
                matchedTags: matches
            });

            return true;
        } finally {
            card.classList.remove("rbg-reveal");
        }
    }

    // 개별 영상 카드 검사
    async function inspectCard(card) {
        if (!initialized || !card.isConnected) {
            log("카드 검사 건너뜀:", {
                initialized,
                connected: card.isConnected
            });
            return;
        }

        if (card.parentElement?.closest(CARD_SELECTOR)) {
            return;
        }

        const videoId = videoIdFrom(card);

        if (videoId && readDone().has(videoId)) {
            return;
        }

        const handle = getChannelHandle(card);
        const hashtags = extractHashtags(card);
        const matches = findBlacklistMatches(hashtags);

        log("카드 진단:", {
            handle,
            hashtags,
            matches,
            whitelisted: handle ? isWhitelisted(handle) : false,
            blacklisted: handle ? isBlacklisted(handle) : false,
            links: [...card.querySelectorAll("a")].map(a =>
                a.getAttribute("href")
            )
        });

        if (handle && isWhitelisted(handle)) {
            log("화이트리스트 통과:", handle);
            return;
        }

        const shouldBlock =
            (handle && isBlacklisted(handle)) || matches.length > 0;

        if (!shouldBlock) {
            log("차단 조건 불일치:", handle);
            return;
        }

        blockLog("차단 조건 충족:", {
            handle,
            matches
        });

        try {
            const blocked = await blockChannel(
                card,
                handle,
                matches
            );

            if (blocked) {
                rememberDone(videoId);
            }
        } catch (err) {
            error("채널 처리 오류:", ...(LOGGING === true ? [handle, err] : [err]));
        }
    }

    // 영상 카드 전체 검사
    async function scan() {
        if (!initialized) return;

        if (scanRunning) {
            scanRequested = true;
            return;
        }

        scanRunning = true;

        try {
            do {
                scanRequested = false;

                const cards = document.querySelectorAll(
                    CARD_SELECTOR
                );
                log("영상 카드 탐색:", cards.length);

                for (const card of cards) {
                    await inspectCard(card);
                }

            } while (scanRequested);

        } catch (err) {
            error("검사 중 오류:", err);

        } finally {
            scanRunning = false;

            if (scanRequested) {
                scheduleScan();
            }
        }
    }

    // 검사 예약
    function scheduleScan() {
        if (!initialized || scanScheduled) return;

        scanScheduled = true;

        requestAnimationFrame(() => {
            scanScheduled = false;
            scan();
        });
    }

    // 유튜브 페이지 이동 감지
    function onNavigate() {
        scheduleScan();
    }

    window.addEventListener("yt-navigate-finish", onNavigate);

    let lastHref = location.href;

    setInterval(() => {
        if (location.href === lastHref) {
            return;
        }

        lastHref = location.href;
        onNavigate();
    }, 400);

    // 동적으로 추가되는 영상 카드 감지
    const observer = new MutationObserver(() => {
        scheduleScan();
    });

    observer.observe(document.body, {
        childList: true,
        subtree: true
    });

    // 데이터베이스 로드 후 필터 시작
    initializeDatabase();

    log("Goodbye RBG!");
})();
