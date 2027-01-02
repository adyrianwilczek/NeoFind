/* =========================================================
   NeoFind Social
   Complete English Version
   ========================================================= */

(function () {
    "use strict";

    /* =========================================================
       ADMIN / OWNER EMAILS
       ========================================================= */

    const OWNER_EMAILS = [
        "adrian.wilczek@hotmail.com"
    ];

    const ADMIN_EMAILS = [
        "adrian.wilczek@hotmail.com",
        "michal.szyszynski@outlook.com",
        "account.neofind@gmail.com",
        "support.neofind@gmail.com",
        "michal.wilkowski@outlook.com",
        "michal.wilkowski@gmail.com"
    ];

    /* =========================================================
       FIREBASE COLLECTIONS
       ========================================================= */

    const NS = {
        root: "neo-social-root",
        profiles: "socialProfiles",
        posts: "socialPosts",
        reels: "socialReels",
        follows: "socialFollows",
        likes: "socialLikes",
        comments: "socialComments",
        moderation: "socialModeration"
    };

    /* =========================================================
       CONSTANTS
       ========================================================= */

    const MAX_AVATAR_SIZE = 5 * 1024 * 1024;
    const ALLOWED_AVATAR_TYPES = Object.freeze(["image/jpeg", "image/png", "image/webp"]);
    const MAX_REEL_SIZE = 100 * 1024 * 1024;
    const MAX_COMMENT_LENGTH = 500;

    const DEFAULT_AVATAR =
        "https://neofind.pl/logo.png";

    /* =========================================================
       HELPERS
       ========================================================= */

    const esc = (value) => {
        return String(value ?? "").replace(
            /[&<>"']/g,
            (char) => ({
                "&": "&amp;",
                "<": "&lt;",
                ">": "&gt;",
                '"': "&quot;",
                "'": "&#39;"
            }[char])
        );
    };

    function currentUser() {
    try {
        if (
            window.auth &&
            window.auth.currentUser
        ) {
            return window.auth.currentUser;
        }

        if (
            !window.firebase ||
            !window.firebase.apps ||
            window.firebase.apps.length === 0
        ) {
            return null;
        }

        return window.firebase.auth().currentUser;

    } catch (error) {
        console.error(
            "NeoSocial auth error:",
            error
        );

        return null;
    }
}
       
    function firebaseDB() {
        return window.db || null;
    }

    function firebaseStorage() {
        if (window.storage) {
            return window.storage;
        }

        try {
            if (
                window.firebase &&
                typeof window.firebase.storage === "function"
            ) {
                return window.firebase.storage();
            }
        } catch (error) {
            console.error(
                "NeoSocial Storage error:",
                error
            );
        }

        return null;
    }

    function normalizeEmail(email) {
        return String(email || "")
            .trim()
            .toLowerCase();
    }

    function getAdminEmails() {
        return [
            ...OWNER_EMAILS,
            ...ADMIN_EMAILS,
            ...(Array.isArray(window.ADMIN_EMAILS)
                ? window.ADMIN_EMAILS
                : []),
            ...(Array.isArray(window.OWNER_EMAILS)
                ? window.OWNER_EMAILS
                : [])
        ]
            .map(normalizeEmail)
            .filter(Boolean);
    }

    function isOwner() {
        const user = currentUser();

        if (!user?.email) {
            return false;
        }

        return OWNER_EMAILS
            .map(normalizeEmail)
            .includes(
                normalizeEmail(user.email)
            );
    }

    function isAdmin() {
        const user = currentUser();

        if (!user?.email) {
            return false;
        }

        return getAdminEmails().includes(
            normalizeEmail(user.email)
        );
    }

    function defaultAvatar() {
        return DEFAULT_AVATAR;
    }

    async function validateAvatarFile(file) {
        if (!file) return "";
        if (!ALLOWED_AVATAR_TYPES.includes(file.type)) {
            return "Choose a JPEG, PNG or WebP image.";
        }
        if (file.size <= 0 || file.size > MAX_AVATAR_SIZE) {
            return "Avatar can be up to 5 MB.";
        }
        if (typeof createImageBitmap === "function") {
            try {
                const bitmap = await createImageBitmap(file);
                bitmap.close();
            } catch (error) {
                return "The selected file is not a valid image.";
            }
        }
        return "";
    }

    function toast(message) {
        let element =
            document.getElementById(
                "neo-social-toast"
            );

        if (!element) {
            element =
                document.createElement("div");

            element.id =
                "neo-social-toast";

            document.body.appendChild(
                element
            );
        }

        element.textContent =
            message;

        element.classList.add(
            "show"
        );

        clearTimeout(
            element._timer
        );

        element._timer =
            setTimeout(() => {
                element.classList.remove(
                    "show"
                );
            }, 2500);
    }

    function closeSocial() {
        document
            .getElementById(NS.root)
            ?.classList.remove(
                "ns-open"
            );
    }

    function getTimestamp(value) {
        if (!value) {
            return 0;
        }

        if (
            typeof value.toMillis ===
            "function"
        ) {
            return value.toMillis();
        }

        if (
            typeof value.seconds ===
            "number"
        ) {
            return value.seconds * 1000;
        }

        if (value instanceof Date) {
            return value.getTime();
        }

        return Number(value) || 0;
    }

    function serverTimestamp() {
        return firebase.firestore
            .FieldValue
            .serverTimestamp();
    }

    function increment(value) {
        return firebase.firestore
            .FieldValue
            .increment(value);
    }

    /*
     * Licznik i dokument relacji zapisujemy w jednej transakcji.
     * Reguły Firestore odrzucają licznik bez pasującego polubienia,
     * komentarza lub obserwowania.
     */
    function stepCount(value, delta) {
        // increment liczy serwer, więc równoczesne kliknięcia się nie gubią.
        if (delta < 0 && !(Number(value) > 0)) return 0;
        return increment(delta);
    }

    async function toggleLike(db, uid, type, targetId) {
        const isReel = type === "reel";
        const likeRef = db.collection(NS.likes).doc(
            isReel ? `${uid}_reel_${targetId}` : `${uid}_${targetId}`
        );
        const targetRef = db.collection(isReel ? NS.reels : NS.posts).doc(targetId);

        await db.runTransaction(async transaction => {
            const like = await transaction.get(likeRef);
            const target = await transaction.get(targetRef);

            if (like.exists) {
                transaction.delete(likeRef);
            } else {
                if (!target.exists) throw new Error("Content not found.");
                transaction.set(likeRef, {
                    uid,
                    [isReel ? "reelId" : "postId"]: targetId,
                    type: isReel ? "reel" : "post",
                    createdAt: serverTimestamp()
                });
            }

            if (target.exists) {
                transaction.update(targetRef, {
                    likes: stepCount(target.data().likes, like.exists ? -1 : 1)
                });
            }
        });
    }

    async function setFollowing(db, uid, targetUid, follow) {
        const followId = makeFollowId(uid, targetUid);
        const followRef = db.collection(NS.follows).doc(followId);
        const ownRef = db.collection(NS.profiles).doc(uid);
        const targetRef = db.collection(NS.profiles).doc(targetUid);

        await db.runTransaction(async transaction => {
            const existing = await transaction.get(followRef);
            const own = await transaction.get(ownRef);
            const target = await transaction.get(targetRef);
            if (existing.exists === follow) return;

            const delta = follow ? 1 : -1;
            if (follow) {
                transaction.set(followRef, {
                    uid,
                    followerUid: uid,
                    followingUid: targetUid,
                    createdAt: serverTimestamp()
                });
            } else {
                transaction.delete(followRef);
            }
            transaction.update(ownRef, {
                following: stepCount(own.data()?.following, delta),
                lastFollowId: followId
            });
            if (target.exists) {
                transaction.update(targetRef, {
                    followers: stepCount(target.data().followers, delta)
                });
            }
        });
    }

    function safeHandle(value) {
        return String(value || "")
            .trim()
            .replace(/^@/, "")
            .toLowerCase()
            .replace(
                /[^a-z0-9_]/g,
                ""
            )
            .slice(0, 25);
    }

    async function copyText(text) {
        try {
            if (
                navigator.clipboard &&
                typeof navigator.clipboard.writeText ===
                    "function"
            ) {
                await navigator.clipboard.writeText(
                    text
                );

                return true;
            }
        } catch (error) {
            console.warn(
                "Clipboard write failed:",
                error
            );
        }

        return false;
    }

    async function shareUrl(
        url,
        title = "NeoSocial"
    ) {
        try {
            if (
                navigator.share &&
                typeof navigator.share ===
                    "function"
            ) {
                await navigator.share({
                    title,
                    url
                });

                return true;
            }

            const copied =
                await copyText(url);

            if (copied) {
                toast("Link copied.");
                return true;
            }

            toast("Could not share the link.");
            return false;

        } catch (error) {
            if (
                error?.name !==
                "AbortError"
            ) {
                console.error(
                    "NeoSocial share error:",
                    error
                );

                toast(
                    "Could not share the link."
                );
            }

            return false;
        }
    }

    /* =========================================================
       CSS
       ========================================================= */

    function injectCSS() {
        if (
            document.getElementById(
                "neo-social-css"
            )
        ) {
            return;
        }

        const style =
            document.createElement(
                "style"
            );

        style.id =
            "neo-social-css";

        style.textContent = `
            #${NS.root}{
                position:fixed;
                inset:0;
                z-index:99990;
                background:#070d11;
                color:#fff;
                font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
                display:none;
                overflow:hidden;
            }

            #${NS.root}.ns-open{
                display:block;
            }

            .ns-layout{
                display:flex;
                width:100%;
                height:100%;
            }

            .ns-sidebar{
                width:240px;
                flex-shrink:0;
                background:#091419;
                border-right:1px solid #193239;
                padding:22px 16px;
                box-sizing:border-box;
            }

            .ns-logo{
                font-size:24px;
                font-weight:800;
                margin-bottom:25px;
            }

            .ns-logo span{
                color:#00e0b5;
            }

            .ns-nav{
                display:grid;
                gap:8px;
            }

            .ns-nav button{
                width:100%;
                text-align:left;
            }

            .ns-main{
                flex:1;
                overflow:auto;
                min-width:0;
            }

            .ns-feed{
                width:min(700px,100%);
                margin:auto;
                padding:25px 15px 90px;
                box-sizing:border-box;
            }

            .ns-card{
                background:#0c1a20;
                border:1px solid #1b343c;
                border-radius:18px;
                padding:16px;
                margin:12px 0;
                box-sizing:border-box;
            }

            .ns-row{
                display:flex;
                align-items:center;
                gap:11px;
            }

            .ns-avatar{
                width:45px;
                height:45px;
                border-radius:50%;
                object-fit:cover;
                background:#17343c;
                flex-shrink:0;
            }

            .ns-avatar-large{
                width:100px;
                height:100px;
            }

            .ns-avatar-clickable{
                cursor:pointer;
            }

            .ns-clickable{
                cursor:pointer;
            }

            .ns-muted{
                color:#78939b;
                font-size:13px;
            }

            .ns-button{
                border:1px solid #25434b;
                background:#10242b;
                color:#fff;
                border-radius:11px;
                padding:9px 13px;
                cursor:pointer;
                transition:.15s;
            }

            .ns-button:hover{
                background:#173139;
            }

            .ns-button.primary{
                background:#00b991;
                border-color:#00b991;
                color:#03100d;
                font-weight:700;
            }

            .ns-button.following{
                background:#17383b;
                border-color:#00b991;
                color:#8ff8e4;
            }

            .ns-button.danger{
                background:#3a171c;
                border-color:#733039;
            }

            .ns-icon-button{
                width:44px;
                height:44px;
                display:inline-flex;
                align-items:center;
                justify-content:center;
                border-radius:12px;
                border:1px solid #25434b;
                background:#10242b;
                color:white;
                cursor:pointer;
                font-size:21px;
            }

            .ns-icon-button:hover{
                background:#173139;
            }

            .ns-input,
            .ns-textarea{
                width:100%;
                box-sizing:border-box;
                border:1px solid #25434b;
                background:#071216;
                color:#fff;
                border-radius:12px;
                padding:12px;
                outline:none;
            }

            .ns-textarea{
                min-height:120px;
                resize:vertical;
            }

            .ns-input:focus,
            .ns-textarea:focus{
                border-color:#00c9a4;
            }

            .ns-topbar{
                display:flex;
                justify-content:space-between;
                align-items:center;
                gap:10px;
            }

            .ns-actions{
                display:flex;
                flex-wrap:wrap;
                gap:7px;
                margin-top:12px;
            }

            .ns-action-icon{
                min-width:44px;
                height:40px;
                display:inline-flex;
                align-items:center;
                justify-content:center;
                gap:5px;
                border:1px solid #25434b;
                background:#10242b;
                color:#fff;
                border-radius:11px;
                cursor:pointer;
                padding:0 10px;
                font-size:17px;
            }

            .ns-action-icon:hover{
                background:#173139;
            }

            .ns-action-icon.active{
                border-color:#00b991;
                background:#17383b;
            }

            .ns-action-number{
                font-size:13px;
                color:#d7e6e8;
            }

            .ns-verified{
                display:inline-block;
                width:17px;
                height:17px;
                border-radius:50%;
                background:#38a9ff;
                margin-left:4px;
                position:relative;
                vertical-align:-3px;
            }

            .ns-verified::after{
                content:"";
                position:absolute;
                width:7px;
                height:4px;
                border-left:2px solid white;
                border-bottom:2px solid white;
                transform:rotate(-45deg);
                left:5px;
                top:5px;
            }

            .ns-post-image{
                display:block;
                width:100%;
                max-height:650px;
                object-fit:cover;
                border-radius:15px;
                margin-top:13px;
            }

            .ns-comments{
                margin-top:12px;
                border-top:1px solid #1b343c;
                padding-top:12px;
            }

            .ns-comment{
                display:flex;
                gap:9px;
                padding:9px 0;
                border-bottom:1px solid #142a31;
            }

            .ns-comment:last-child{
                border-bottom:0;
            }

            .ns-comment-avatar{
                width:34px;
                height:34px;
                border-radius:50%;
                object-fit:cover;
                flex-shrink:0;
                cursor:pointer;
            }

            .ns-comment-body{
                flex:1;
                min-width:0;
            }

            .ns-comment-text{
                margin-top:3px;
                word-break:break-word;
            }

            .ns-comment-form{
                display:flex;
                gap:7px;
                margin-top:10px;
            }

            .ns-comment-form input{
                flex:1;
            }

            .ns-profile-head{
                text-align:center;
            }

            .ns-profile-stats{
                display:flex;
                justify-content:center;
                gap:35px;
                margin-top:20px;
            }

            .ns-profile-stat strong{
                display:block;
                font-size:21px;
            }

            .ns-profile-stat span{
                color:#78939b;
                font-size:12px;
            }

            .ns-profile-edit{
                text-align:left;
                margin-top:20px;
            }

            .ns-admin-grid{
                display:grid;
                grid-template-columns:repeat(3,1fr);
                gap:10px;
            }

            .ns-stat{
                background:#0c1a20;
                border:1px solid #1b343c;
                border-radius:15px;
                padding:15px;
            }

            .ns-stat strong{
                display:block;
                font-size:23px;
                margin-top:5px;
            }

            .ns-mobile-nav{
                display:none;
            }

            .ns-user-result{
                cursor:pointer;
                transition:.15s;
            }

            .ns-user-result:hover{
                border-color:#00b991;
            }

            .ns-user-result-actions{
                display:flex;
                gap:7px;
                align-items:center;
            }

            .ns-reels{
                width:100%;
                height:100%;
                overflow-y:auto;
                scroll-snap-type:y mandatory;
            }

            .ns-reel{
                height:100vh;
                max-width:600px;
                margin:auto;
                position:relative;
                scroll-snap-align:start;
                overflow:hidden;
                background:#050a0d;
            }

            .ns-reel-video{
                position:absolute;
                inset:0;
                width:100%;
                height:100%;
                object-fit:cover;
                background:#000;
            }

            .ns-reel-placeholder{
                position:absolute;
                inset:0;
                background:
                    radial-gradient(
                        circle at 20% 20%,
                        #00d9b0,
                        transparent 30%
                    ),
                    radial-gradient(
                        circle at 80% 75%,
                        #355fff,
                        transparent 35%
                    ),
                    #080f12;
            }

            .ns-reel-gradient{
                position:absolute;
                inset:0;
                background:linear-gradient(
                    transparent 45%,
                    rgba(0,0,0,.9)
                );
                pointer-events:none;
            }

            .ns-reel-info{
                position:absolute;
                left:18px;
                right:90px;
                bottom:25px;
                z-index:5;
            }

            .ns-reel-actions{
                position:absolute;
                right:12px;
                bottom:25px;
                z-index:6;
                display:grid;
                gap:6px;
                justify-items:center;
            }

            .ns-reel-action{
                width:50px;
                height:50px;
                border-radius:50%;
                border:1px solid #ffffff25;
                background:#0009;
                color:white;
                font-size:21px;
                cursor:pointer;
                display:flex;
                align-items:center;
                justify-content:center;
            }

            .ns-reel-action.active{
                border-color:#00b991;
                background:#10342f;
            }

            .ns-reel-count{
                font-size:12px;
                color:white;
            }

            .ns-reel-id{
                color:#78939b;
                font-size:11px;
                margin-top:8px;
            }

            .ns-volume{
                position:absolute;
                right:15px;
                top:15px;
                z-index:8;
            }

            .ns-profile-post{
                margin-top:10px;
            }

            .ns-empty{
                padding:15px 0;
                color:#78939b;
                text-align:center;
            }

            #neo-social-toast{
                position:fixed;
                z-index:100001;
                left:50%;
                bottom:25px;
                transform:translateX(-50%);
                background:#14272e;
                border:1px solid #31525b;
                color:white;
                padding:12px 18px;
                border-radius:12px;
                display:none;
                max-width:min(90vw,500px);
                text-align:center;
            }

            #neo-social-toast.show{
                display:block;
            }

            .ns-follow-row{
                display:flex;
                justify-content:center;
                gap:10px;
                margin-top:15px;
                flex-wrap:wrap;
            }

            .ns-back{
                margin-bottom:10px;
            }

            @media(max-width:700px){

                .ns-sidebar{
                    display:none;
                }

                .ns-mobile-nav{
                    display:flex;
                    position:fixed;
                    z-index:100000;
                    bottom:0;
                    left:0;
                    right:0;
                    height:64px;
                    background:#081419;
                    border-top:1px solid #19343b;
                    justify-content:space-around;
                    align-items:center;
                }

                .ns-mobile-nav .ns-button{
                    border:0;
                    background:transparent;
                    font-size:14px;
                    padding:6px;
                }

                .ns-admin-grid{
                    grid-template-columns:1fr 1fr;
                }

                .ns-comment-form{
                    flex-direction:column;
                }

                .ns-user-result{
                    align-items:center;
                }

                .ns-action-icon{
                    min-width:42px;
                }
            }
        `;

        document.head.appendChild(style);
    }

    /* =========================================================
       ROOT
       ========================================================= */

    function createRoot() {
        if (
            document.getElementById(
                NS.root
            )
        ) {
            return;
        }

        const root =
            document.createElement("div");

        root.id =
            NS.root;

        root.innerHTML = `
            <div class="ns-layout">

                <aside class="ns-sidebar">

                    <div class="ns-logo">
                        Neo<span>Social</span>
                    </div>

                    <div class="ns-nav">

                        <button
                            class="ns-button"
                            data-page="home">
                            Home
                        </button>

                        <button
                            class="ns-button"
                            data-page="reels">
                            Reels
                        </button>

                        <button
                            class="ns-button"
                            data-page="search">
                            Search
                        </button>

                        <button
                            class="ns-button"
                            data-page="create">
                            + Create
                        </button>

                        <button
                            class="ns-button"
                            data-page="profile">
                            Profile
                        </button>

                        <button
                            class="ns-button"
                            data-page="admin"
                            id="ns-admin-nav">
                            Admin
                        </button>

                        <button
                            class="ns-button"
                            id="ns-close">
                            ← NeoFind
                        </button>

                    </div>

                </aside>

                <main
                    class="ns-main"
                    id="ns-main">
                </main>

            </div>

            <nav class="ns-mobile-nav">

                <button
                    class="ns-button"
                    data-page="home">
                    Home
                </button>

                <button
                    class="ns-button"
                    data-page="reels">
                    Reels
                </button>

                <button
                    class="ns-button"
                    data-page="search">
                    Search
                </button>

                <button
                    class="ns-button"
                    data-page="create">
                    +
                </button>

                <button
                    class="ns-button"
                    data-page="profile">
                    Profile
                </button>

            </nav>
        `;

        document.body.appendChild(
            root
        );

        root
            .querySelectorAll(
                "[data-page]"
            )
            .forEach(button => {
                button.addEventListener(
                    "click",
                    () => {
                        render(
                            button.dataset.page
                        );
                    }
                );
            });

        root
            .querySelector("#ns-close")
            ?.addEventListener(
                "click",
                closeSocial
            );

        updateAdminVisibility();
    }

    function updateAdminVisibility() {
        const button =
            document.getElementById(
                "ns-admin-nav"
            );

        if (!button) {
            return;
        }

        button.style.display =
            isAdmin()
            ? ""
            : "none";
    }

    /* =========================================================
       FIRESTORE
       ========================================================= */

    async function getDocs(
        collectionName,
        approvedOnly = false
    ) {
        const db =
            firebaseDB();

        if (!db) {
            return [];
        }

        try {
            let query =
                db.collection(
                    collectionName
                );

            if (approvedOnly) {
                query = query.where(
                    "moderationStatus",
                    "==",
                    "approved"
                );
            }

            const result =
                await query
                    .limit(300)
                    .get();

            return result.docs
                .map(doc => ({
                    id: doc.id,
                    ...doc.data()
                }))
                .sort(
                    (a, b) =>
                        getTimestamp(
                            b.createdAt
                        ) -
                        getTimestamp(
                            a.createdAt
                        )
                );

        } catch (error) {
            console.error(
                `NeoSocial: unable to fetch ${collectionName}`,
                error
            );

            return [];
        }
    }

    async function getProfile(uid) {
        const db =
            firebaseDB();

        if (!db || !uid) {
            return {};
        }

        try {
            const doc =
                await db
                    .collection(
                        NS.profiles
                    )
                    .doc(uid)
                    .get();

            if (doc.exists) {
                return {
                    uid,
                    ...doc.data()
                };
            }

        } catch (error) {
            console.error(
                "NeoSocial profile error:",
                error
            );
        }

        return {
            uid,
            username: "",
            handle: "",
            avatar: "",
            bio: "",
            followers: 0,
            following: 0,
            verified: false,
            warnings: 0,
            banned: false
        };
    }

    async function ensureProfile() {
        const user =
            currentUser();

        const db =
            firebaseDB();

        if (!user || !db) {
            return null;
        }

        const ref =
            db
                .collection(
                    NS.profiles
                )
                .doc(
                    user.uid
                );

        try {
            const snap =
                await ref.get();

            if (!snap.exists) {

                let baseHandle =
                    (user.displayName || "user" + user.uid.slice(0, 6))
                        .replace(
                            /[^a-zA-Z0-9_]/g,
                            ""
                        )
                        .slice(
                            0,
                            20
                        )
                        .toLowerCase();

                if (!baseHandle) {
                    baseHandle =
                        "user";
                }

                const profile = {
                    uid:
                        user.uid,
                    username:
                        user.displayName ||
                        "NeoUser",
                    ...(socialHandleChangesUnavailable() ? {} : { handle: baseHandle }),
                    avatar:
                        user.photoURL ||
                        defaultAvatar(),
                    bio:
                        "NeoFind user",
                    followers:
                        0,
                    following:
                        0,
                    verified:
                        false,
                    warnings:
                        0,
                    banned:
                        false,
                    createdAt:
                        serverTimestamp()
                };

                await ref.set(
                    profile
                );

                return {
                    ...profile
                };
            }

            const profile = {
                uid:
                    user.uid,
                ...snap.data()
            };

            return profile;

        } catch (error) {
            console.error(
                "NeoSocial ensureProfile:",
                error
            );

            return null;
        }
    }

    /* =========================================================
       FOLLOW SYSTEM
       ========================================================= */

    function makeFollowId(
        followerUid,
        followingUid
    ) {
        return `${followerUid}_${followingUid}`;
    }

    async function isFollowing(
        targetUid
    ) {
        const user =
            currentUser();

        const db =
            firebaseDB();

        if (
            !user ||
            !db ||
            !targetUid
        ) {
            return false;
        }

        if (
            user.uid ===
            targetUid
        ) {
            return false;
        }

        try {
            const snap =
                await db
                    .collection(
                        NS.follows
                    )
                    .doc(
                        makeFollowId(
                            user.uid,
                            targetUid
                        )
                    )
                    .get();

            return snap.exists;

        } catch (error) {
            console.error(
                "NeoSocial isFollowing:",
                error
            );

            return false;
        }
    }

    async function followUser(
        targetUid
    ) {
        const user =
            currentUser();

        const db =
            firebaseDB();

        if (!user || !db) {
            toast(
                "You must be logged in."
            );
            return;
        }

        if (!targetUid) {
            toast(
                "User not found."
            );
            return;
        }

        if (
            user.uid ===
            targetUid
        ) {
            toast(
                "You cannot follow yourself."
            );
            return;
        }

        try {
            const targetProfile =
                await getProfile(
                    targetUid
                );

            if (
                !targetProfile?.uid
            ) {
                toast(
                    "User not found."
                );
                return;
            }

            const followId =
                makeFollowId(
                    user.uid,
                    targetUid
                );

            const followRef =
                db
                    .collection(
                        NS.follows
                    )
                    .doc(
                        followId
                    );

            const existing =
                await followRef.get();

            if (
                existing.exists
            ) {
                await unfollowUser(
                    targetUid
                );
                return;
            }

            if (!await ensureProfile()) {
                throw new Error("Own profile unavailable.");
            }

            await setFollowing(db, user.uid, targetUid, true);

            toast(
                "Following."
            );

            await renderUserProfile(
                targetUid
            );

        } catch (error) {
            console.error(
                "NeoSocial followUser:",
                error
            );

            toast(
                error?.code ===
                    "permission-denied"
                    ?
                    "Follow permission denied. Check Firestore Rules."
                    :
                    "Could not follow this user."
            );
        }
    }

    async function unfollowUser(
        targetUid
    ) {
        const user =
            currentUser();

        const db =
            firebaseDB();

        if (!user || !db) {
            toast(
                "You must be logged in."
            );
            return;
        }

        if (!targetUid) {
            return;
        }

        try {
            const followId =
                makeFollowId(
                    user.uid,
                    targetUid
                );

            const followRef =
                db
                    .collection(
                        NS.follows
                    )
                    .doc(
                        followId
                    );

            const existing =
                await followRef.get();

            if (
                !existing.exists
            ) {
                await renderUserProfile(
                    targetUid
                );

                return;
            }

            await setFollowing(db, user.uid, targetUid, false);

            toast(
                "Unfollowed."
            );

            await renderUserProfile(
                targetUid
            );

        } catch (error) {
            console.error(
                "NeoSocial unfollowUser:",
                error
            );

            toast(
                error?.code ===
                    "permission-denied"
                    ?
                    "Unfollow permission denied. Check Firestore Rules."
                    :
                    "Could not unfollow this user."
            );
        }
    }

    /* =========================================================
       ROUTER
       ========================================================= */

    async function render(
        page = "home"
    ) {
        createRoot();
        injectCSS();
        updateAdminVisibility();

        const main =
            document.getElementById(
                "ns-main"
            );

        if (!main) {
            return;
        }

        if (page !== "profile" && socialPublicUnavailable()) {
            return renderSocialUnavailable(main);
        }

        if (
            page === "home"
        ) {
            return renderHome(
                main
            );
        }

        if (
            page === "reels"
        ) {
            return renderReels(
                main
            );
        }

        if (
            page === "create"
        ) {
            return renderCreate(
                main
            );
        }

        if (
            page === "profile"
        ) {
            return renderProfile(
                main
            );
        }

        if (
            page === "search"
        ) {
            return renderSearch(
                main
            );
        }

        if (
            page === "admin"
        ) {
            return renderAdmin(
                main
            );
        }

        return renderHome(
            main
        );
    }

    /* =========================================================
       HOME
       ========================================================= */

    async function renderHome(
        main
    ) {
        const posts =
            (await getDocs(NS.posts, true)).filter(post => post.moderationStatus === "approved");

        main.innerHTML = `
            <div class="ns-feed">

                <div class="ns-topbar">

                    <h1>
                        NeoFind Social
                    </h1>

                    <button
                        class="ns-button"
                        id="ns-refresh">
                        Refresh
                    </button>

                </div>

                ${
                    posts.length
                    ?
                    posts
                        .map(
                            renderPost
                        )
                        .join("")
                    :
                    `
                    <div class="ns-card">

                        <h2>
                            Welcome to NeoSocial
                        </h2>

                        <p class="ns-muted">
                            There are no posts yet.
                        </p>

                    </div>
                    `
                }

            </div>
        `;

        document
            .getElementById(
                "ns-refresh"
            )
            ?.addEventListener(
                "click",
                () =>
                    render(
                        "home"
                    )
            );

        bindPostEvents(
            main
        );
    }

    function bindPostEvents(
        container
    ) {
        container
            .querySelectorAll(
                "[data-open-profile]"
            )
            .forEach(
                button => {
                    button.addEventListener(
                        "click",
                        event => {
                            event.stopPropagation();

                            renderUserProfile(
                                button
                                    .dataset
                                    .openProfile
                            );
                        }
                    );
                }
            );

        container
            .querySelectorAll(
                "[data-like-post]"
            )
            .forEach(
                button => {
                    button.addEventListener(
                        "click",
                        () => {
                            likePost(
                                button
                                    .dataset
                                    .likePost
                            );
                        }
                    );
                }
            );

        container
            .querySelectorAll(
                "[data-comments-post]"
            )
            .forEach(
                button => {
                    button.addEventListener(
                        "click",
                        () => {
                            togglePostComments(
                                button
                                    .dataset
                                    .commentsPost
                            );
                        }
                    );
                }
            );

        container
            .querySelectorAll(
                "[data-share-post]"
            )
            .forEach(
                button => {
                    button.addEventListener(
                        "click",
                        () => {
                            sharePost(
                                button
                                    .dataset
                                    .sharePost
                            );
                        }
                    );
                }
            );

        bindModerationEvents(container);

        container
            .querySelectorAll(
                "[data-delete-post]"
            )
            .forEach(
                button => {
                    button.addEventListener(
                        "click",
                        () => {
                            deletePost(
                                button
                                    .dataset
                                    .deletePost
                            );
                        }
                    );
                }
            );
    }

    function bindModerationEvents(container) {
        container.querySelectorAll("[data-report-content]").forEach(button => {
            button.addEventListener("click", async event => {
                event.preventDefault(); event.stopPropagation();
                const input = prompt("Report reason: spam, harassment, impersonation, inappropriate, or other", "other");
                if (!input) return;
                const reason = ["spam","harassment","impersonation","inappropriate","other"].includes(input.trim().toLowerCase()) ? input.trim().toLowerCase() : "other";
                const card = button.closest("[data-author-uid]");
                try {
                    if (!window.NeoEconomy) throw new Error("Neo Economy unavailable");
                    await window.NeoEconomy.call("report", {targetUid: card && card.dataset.authorUid || "", targetId: button.dataset.reportContent, reason, details: ""});
                    if (typeof window.trackNeoAdvancementProgress === "function") await window.trackNeoAdvancementProgress("reportsSent");
                    toast("Report submitted.");
                } catch (error) { console.error("Social report failed:", error); toast("Could not submit report."); }
            });
        });
        container.querySelectorAll("[data-block-author]").forEach(button => {
            button.addEventListener("click", async event => {
                event.preventDefault(); event.stopPropagation();
                const uid = button.dataset.blockAuthor;
                if (!uid || !confirm("Block this user? Their posts and reels will be hidden from your NeoSocial view.")) return;
                try {
                    if (!window.NeoEconomy) throw new Error("Neo Economy unavailable");
                    await window.NeoEconomy.call("blockUser", {targetUid: uid, blocked: true});
                    if (window.NeoEconomy.refreshBlocked) await window.NeoEconomy.refreshBlocked();
                    toast("User blocked.");
                } catch (error) { console.error("Social block failed:", error); toast("Could not block this user."); }
            });
        });
    }

    function renderPost(
        post
    ) {
        return `
            <article
                class="ns-card"
                data-author-uid="${esc(post.uid || "")}">

                <div class="ns-row">

                    <img
                        class="ns-avatar ns-avatar-clickable"
                        data-open-profile="${esc(
                            post.uid ||
                            ""
                        )}"
                        src="${esc(
                            post.avatar ||
                            defaultAvatar()
                        )}"
                        onerror="this.src='${defaultAvatar()}'"
                    >

                    <div
                        style="flex:1">

                        <b
                            class="ns-clickable"
                            data-open-profile="${esc(
                                post.uid ||
                                ""
                            )}">

                            ${esc(
                                post.username ||
                                "NeoUser"
                            )}

                            ${
                                post.verified
                                ?
                                `<span class="ns-verified"></span>`
                                :
                                ""
                            }

                        </b>

                        <div
                            class="ns-muted">

                            @${esc(
                                post.handle ||
                                "user"
                            )}

                        </div>

                    </div>

                </div>

                ${
                    post.text
                    ?
                    `
                    <p>
                        ${esc(
                            post.text
                        )}
                    </p>
                    `
                    :
                    ""
                }

                ${
                    post.imageUrl
                    ?
                    `
                    <img
                        class="ns-post-image"
                        src="${esc(
                            post.imageUrl
                        )}"
                    >
                    `
                    :
                    ""
                }

                <div
                    class="ns-actions">

                    <button
                        class="ns-action-icon"
                        data-like-post="${esc(
                            post.id
                        )}"
                        title="Like">

                        <span>
                            ❤️
                        </span>

                        <span
                            class="ns-action-number">

                            ${Number(
                                post.likes ||
                                0
                            )}

                        </span>

                    </button>

                    <button
                        class="ns-action-icon"
                        data-comments-post="${esc(
                            post.id
                        )}"
                        title="Comments">

                        <span>
                            💬
                        </span>

                        <span
                            class="ns-action-number">

                            ${
                                Number(
                                    post.comments ||
                                    0
                                )
                            }

                        </span>

                    </button>

                    <button
                        class="ns-action-icon"
                        data-share-post="${esc(
                            post.id
                        )}"
                        title="Share">

                        ↗️

                    </button>

                    ${
                        isAdmin()
                        ?
                        `
                        <button
                            class="ns-button danger"
                            data-delete-post="${esc(
                                post.id
                            )}">
                            🗑️
                        </button>
                        `
                        :
                        ""
                    }

                </div>

                <div class="ns-actions ns-moderation-actions" style="margin-top:8px;gap:8px">
                    <button class="ns-action-icon" data-report-content="${esc(post.id)}" title="Report post">Report</button>
                    ${post.uid && currentUser() && post.uid !== currentUser().uid ? `<button class="ns-action-icon" data-block-author="${esc(post.uid)}" title="Block author">Block</button>` : ""}
                </div>

                <div
                    id="ns-post-comments-${esc(
                        post.id
                    )}"
                    class="ns-comments"
                    style="display:none">
                </div>

            </article>
        `;
    }

    /* =========================================================
       POST LIKES
       ========================================================= */

    async function likePost(
        postId
    ) {
        const user =
            currentUser();

        const db =
            firebaseDB();

        if (
            !user ||
            !db
        ) {
            toast(
                "You must be logged in."
            );
            return;
        }

        try {
            await toggleLike(db, user.uid, "post", postId);

            await render(
                "home"
            );

        } catch (error) {
            console.error(
                "NeoSocial likePost:",
                error
            );

            toast(
                "Could not update the like."
            );
        }
    }

    /* =========================================================
       POST COMMENTS
       ========================================================= */

    async function togglePostComments(
        postId
    ) {
        const box =
            document.getElementById(
                `ns-post-comments-${postId}`
            );

        if (!box) {
            return;
        }

        if (
            box.style.display ===
            "block"
        ) {
            box.style.display =
                "none";

            return;
        }

        box.style.display =
            "block";

        await renderComments(
            box,
            "post",
            postId
        );
    }

    /* =========================================================
       COMMENTS
       ========================================================= */

    async function getComments(
        type,
        targetId
    ) {
        if (socialPublicUnavailable() && !isAdmin()) return [];
        const db =
            firebaseDB();

        if (!db) {
            return [];
        }

        try {
            const result =
                await db
                    .collection(
                        NS.comments
                    )
                    .where(
                        "type",
                        "==",
                        type
                    )
                    .where(
                        "targetId",
                        "==",
                        targetId
                    )
                    .limit(100)
                    .get();

            return result.docs
                .map(doc => ({
                    id:
                        doc.id,
                    ...doc.data()
                }))
                .sort(
                    (a, b) =>
                        getTimestamp(
                            a.createdAt
                        ) -
                        getTimestamp(
                            b.createdAt
                        )
                );

        } catch (error) {
            console.error(
                "NeoSocial comments:",
                error
            );

            return [];
        }
    }

    function renderComment(
        comment
    ) {
        const user =
            currentUser();

        const canDelete =
            isAdmin() ||
            user?.uid ===
                comment.uid;

        return `
            <div
                class="ns-comment">

                <img
                    class="ns-comment-avatar"
                    src="${esc(
                        comment.avatar ||
                        defaultAvatar()
                    )}"
                    data-open-profile="${esc(
                        comment.uid ||
                        ""
                    )}"
                    onerror="this.src='${defaultAvatar()}'"
                >

                <div
                    class="ns-comment-body">

                    <b
                        class="ns-clickable"
                        data-open-profile="${esc(
                            comment.uid ||
                            ""
                        )}">

                        ${esc(
                            comment.username ||
                            "NeoUser"
                        )}

                        ${
                            comment.verified
                            ?
                            `<span class="ns-verified"></span>`
                            :
                            ""
                        }

                    </b>

                    <div
                        class="ns-muted">

                        @${esc(
                            comment.handle ||
                            "user"
                        )}

                    </div>

                    <div
                        class="ns-comment-text">

                        ${esc(
                            comment.text ||
                            ""
                        )}

                    </div>

                    ${
                        canDelete
                        ?
                        `
                        <button
                            class="ns-button danger"
                            style="margin-top:5px;padding:5px 8px;font-size:11px"
                            data-delete-comment="${esc(
                                comment.id
                            )}">
                            Delete
                        </button>
                        `
                        :
                        ""
                    }

                </div>

            </div>
        `;
    }

    function bindCommentEvents(
        box,
        type,
        targetId
    ) {
        box
            .querySelectorAll(
                "[data-open-profile]"
            )
            .forEach(
                button => {
                    button.addEventListener(
                        "click",
                        () => {
                            renderUserProfile(
                                button
                                    .dataset
                                    .openProfile
                            );
                        }
                    );
                }
            );

        box
            .querySelectorAll(
                "[data-delete-comment]"
            )
            .forEach(
                button => {
                    button.addEventListener(
                        "click",
                        async () => {

                            await deleteComment(
                                button
                                    .dataset
                                    .deleteComment
                            );

                            await renderComments(
                                box,
                                type,
                                targetId
                            );
                        }
                    );
                }
            );
    }

    async function renderComments(
        box,
        type,
        targetId
    ) {
        const comments =
            await getComments(
                type,
                targetId
            );

        const user =
            currentUser();

        box.innerHTML = `
            <div
                class="ns-comments-list">

                ${
                    comments.length
                    ?
                    comments
                        .map(
                            renderComment
                        )
                        .join("")
                    :
                    `
                    <p
                        class="ns-muted">
                        No comments yet.
                    </p>
                    `
                }

            </div>

            ${
                user
                ?
                `
                <div
                    class="ns-comment-form">

                    <input
                        class="ns-input"
                        id="ns-comment-input-${esc(
                            targetId
                        )}"
                        placeholder="Write a comment..."
                    >

                    <button
                        class="ns-button primary"
                        id="ns-comment-send-${esc(
                            targetId
                        )}">
                        Send
                    </button>

                </div>
                `
                :
                `
                <p
                    class="ns-muted">
                    Log in to comment.
                </p>
                `
            }
        `;

        document
            .getElementById(
                `ns-comment-send-${targetId}`
            )
            ?.addEventListener(
                "click",
                async () => {

                    const input =
                        document.getElementById(
                            `ns-comment-input-${targetId}`
                        );

                    const success =
                        await addComment(
                            type,
                            targetId,
                            input?.value ||
                                ""
                        );

                    if (
                        success
                    ) {
                        await renderComments(
                            box,
                            type,
                            targetId
                        );
                    }
                }
            );

        bindCommentEvents(
            box,
            type,
            targetId
        );
    }

    async function addComment(
        type,
        targetId,
        text
    ) {
        if (socialPublicUnavailable()) {
            toast(socialPublicUnavailableMessage());
            return false;
        }
        const user =
            currentUser();

        const db =
            firebaseDB();

        if (
            !user ||
            !db
        ) {
            toast(
                "You must be logged in."
            );

            return false;
        }

        text =
            String(
                text ||
                ""
            )
                .trim();

        if (!text) {
            toast(
                "Comment cannot be empty."
            );

            return false;
        }

        if (
            text.length >
            MAX_COMMENT_LENGTH
        ) {
            toast(
                `Comment can contain a maximum of ${MAX_COMMENT_LENGTH} characters.`
            );

            return false;
        }

        try {
            const profile =
                await ensureProfile();

            if (!profile) {
                toast(socialPublicUnavailableMessage());
                return false;
            }

            const commentRef =
                db.collection(NS.comments).doc();

            const targetRef =
                db
                    .collection(
                        type === "reel" ? NS.reels : NS.posts
                    )
                    .doc(targetId);

            await db.runTransaction(async transaction => {
                const target =
                    await transaction.get(targetRef);

                if (!target.exists) {
                    throw new Error("Content not found.");
                }

                transaction.set(commentRef, {
                    uid:
                        user.uid,

                    username:
                        profile.username ||
                        "",

                    handle:
                        profile.handle ||
                        "",

                    avatar:
                        profile.avatar ||
                        "",

                    verified:
                        !!profile.verified,

                    type:
                        type,

                    targetId:
                        targetId,

                    text:
                        text,

                    createdAt:
                        serverTimestamp()
                });

                transaction.update(targetRef, {
                    comments: stepCount(target.data().comments, 1),
                    lastCommentId: commentRef.id
                });
            });

            toast(
                "Comment added."
            );

            return true;

        } catch (error) {
            console.error(
                "NeoSocial addComment:",
                error
            );

            toast(
                error?.code ===
                    "permission-denied"
                    ?
                    "Comment permission denied. Check Firestore Rules."
                    :
                    "Could not add the comment."
            );

            return false;
        }
    }

    async function deleteComment(
        commentId
    ) {
        const user =
            currentUser();

        const db =
            firebaseDB();

        if (
            !user ||
            !db
        ) {
            return false;
        }

        try {
            const ref =
                db
                    .collection(
                        NS.comments
                    )
                    .doc(
                        commentId
                    );

            const snap =
                await ref.get();

            if (
                !snap.exists
            ) {
                return false;
            }

            const comment =
                snap.data();

            if (
                comment.uid !==
                    user.uid &&
                !isAdmin()
            ) {
                toast(
                    "You cannot delete this comment."
                );

                return false;
            }

            const targetRef =
                db
                    .collection(
                        comment.type ===
                            "reel"
                            ?
                            NS.reels
                            :
                            NS.posts
                    )
                    .doc(
                        comment.targetId
                    );

            await db.runTransaction(async transaction => {
                const current = await transaction.get(ref);
                const target = await transaction.get(targetRef);
                if (!current.exists) return;

                transaction.delete(ref);
                if (target.exists) {
                    transaction.update(targetRef, {
                        comments: stepCount(target.data().comments, -1),
                        lastCommentId: commentId
                    });
                }
            });

            toast(
                "Comment deleted."
            );

            return true;

        } catch (error) {
            console.error(
                "NeoSocial deleteComment:",
                error
            );

            toast(
                "Could not delete the comment."
            );

            return false;
        }
    }

    /* =========================================================
       REELS
       ========================================================= */

    async function renderReels(
        main
    ) {
        const reels =
            (await getDocs(NS.reels, true)).filter(reel => reel.moderationStatus === "approved");

        main.innerHTML = `
            <section
                class="ns-reels">

                ${
                    reels.length
                    ?
                    reels
                        .map(
                            renderReel
                        )
                        .join("")
                    :
                    `
                    <article
                        class="ns-reel">

                        <div
                            class="ns-reel-placeholder">
                        </div>

                        <div
                            class="ns-reel-gradient">
                        </div>

                        <div
                            class="ns-reel-info">

                            <h2>
                                NeoSocial Reels
                            </h2>

                            <p>
                                There are no reels yet.
                            </p>

                            <button
                                class="ns-button primary"
                                id="ns-first-reel">
                                + Create a reel
                            </button>

                        </div>

                    </article>
                    `
                }

            </section>
        `;

        document
            .getElementById(
                "ns-first-reel"
            )
            ?.addEventListener(
                "click",
                () =>
                    render(
                        "create"
                    )
            );

        main
            .querySelectorAll(
                "[data-like-reel]"
            )
            .forEach(
                button => {
                    button.addEventListener(
                        "click",
                        () =>
                            likeReel(
                                button
                                    .dataset
                                    .likeReel
                            )
                    );
                }
            );

        main
            .querySelectorAll(
                "[data-comments-reel]"
            )
            .forEach(
                button => {
                    button.addEventListener(
                        "click",
                        () =>
                            openReelComments(
                                button
                                    .dataset
                                    .commentsReel
                            )
                    );
                }
            );

        main
            .querySelectorAll(
                "[data-volume-reel]"
            )
            .forEach(
                button => {
                    button.addEventListener(
                        "click",
                        () =>
                            toggleReelSound(
                                button
                                    .dataset
                                    .volumeReel,
                                button
                            )
                    );
                }
            );

        main
            .querySelectorAll(
                "[data-share-reel]"
            )
            .forEach(
                button => {
                    button.addEventListener(
                        "click",
                        () =>
                            shareReel(
                                button
                                    .dataset
                                    .shareReel
                            )
                    );
                }
            );

        main
            .querySelectorAll(
                "[data-open-profile]"
            )
            .forEach(
                button => {
                    button.addEventListener(
                        "click",
                        event => {
                            event.stopPropagation();

                            renderUserProfile(
                                button
                                    .dataset
                                    .openProfile
                            );
                        }
                    );
                }
            );

        bindModerationEvents(main);

        setupReelVideos(
            main
        );
    }

    function renderReel(
        reel
    ) {
        const publicId =
            reel.publicId ||
            reel.id;

        return `
            <article
                class="ns-reel"
                data-author-uid="${esc(reel.uid || "")}"
                data-reel="${esc(
                    reel.id
                )}">

                ${
                    reel.videoUrl
                    ?
                    `
                    <video
                        id="ns-video-${esc(
                            reel.id
                        )}"
                        class="ns-reel-video"
                        src="${esc(
                            reel.videoUrl
                        )}"
                        autoplay
                        muted
                        loop
                        playsinline
                        preload="metadata">
                    </video>
                    `
                    :
                    `
                    <div
                        class="ns-reel-placeholder">
                    </div>
                    `
                }

                <button
                    class="ns-reel-action ns-volume"
                    data-volume-reel="${esc(
                        reel.id
                    )}"
                    title="Sound">

                    🔇

                </button>

                <div
                    class="ns-reel-gradient">
                </div>

                <div
                    class="ns-reel-info">

                    <div
                        class="ns-row"
                        style="gap:9px">

                        <img
                            class="ns-avatar"
                            style="width:42px;height:42px;cursor:pointer"
                            data-open-profile="${esc(
                                reel.uid ||
                                ""
                            )}"
                            src="${esc(
                                reel.avatar ||
                                defaultAvatar()
                            )}"
                            onerror="this.src='${defaultAvatar()}'"
                        >

                        <div>

                            <b
                                class="ns-clickable"
                                data-open-profile="${esc(
                                    reel.uid ||
                                    ""
                                )}">

                                ${esc(
                                    reel.username ||
                                    "NeoUser"
                                )}

                                ${
                                    reel.verified
                                    ?
                                    `<span class="ns-verified"></span>`
                                    :
                                    ""
                                }

                            </b>

                            <div
                                class="ns-muted">

                                @${esc(
                                    reel.handle ||
                                    "user"
                                )}

                            </div>

                        </div>

                    </div>

                    ${
                        reel.caption
                        ?
                        `
                        <p>
                            ${esc(
                                reel.caption
                            )}
                        </p>
                        `
                        :
                        ""
                    }

                    <div
                        class="ns-reel-id">

                        neofind.pl/social/reel/${esc(
                            publicId
                        )}

                    </div>

                </div>

                <div
                    class="ns-reel-actions">

                    <button
                        class="ns-reel-action"
                        data-like-reel="${esc(
                            reel.id
                        )}"
                        title="Like">

                        ❤️

                    </button>

                    <small
                        class="ns-reel-count">

                        ${Number(
                            reel.likes ||
                            0
                        )}

                    </small>

                    <button
                        class="ns-reel-action"
                        data-comments-reel="${esc(
                            reel.id
                        )}"
                        title="Comments">

                        💬

                    </button>

                    <small
                        class="ns-reel-count">

                        ${Number(
                            reel.comments ||
                            0
                        )}

                    </small>

                    <button
                        class="ns-reel-action"
                        data-share-reel="${esc(
                            publicId
                        )}"
                        title="Share">

                        ↗️

                    </button>

                </div>

                <div class="ns-reel-actions ns-moderation-actions" style="margin-top:8px">
                    <button class="ns-reel-action" data-report-content="${esc(reel.id)}" title="Report reel">Report</button>
                    ${reel.uid && currentUser() && reel.uid !== currentUser().uid ? `<button class="ns-reel-action" data-block-author="${esc(reel.uid)}" title="Block author">Block</button>` : ""}
                </div>

            </article>
        `;
    }

    function setupReelVideos(
        main
    ) {
        const videos =
            main.querySelectorAll(
                ".ns-reel-video"
            );

        videos.forEach(
            video => {

                video.muted =
                    true;

                video
                    .play()
                    .catch(
                        () => {}
                    );

                video.addEventListener(
                    "click",
                    () => {

                        if (
                            video.paused
                        ) {

                            video
                                .play()
                                .catch(
                                    () => {}
                                );

                        } else {

                            video.pause();

                        }

                    }
                );
            }
        );

        if (
            "IntersectionObserver"
            in window
        ) {

            const observer =
                new IntersectionObserver(
                    entries => {

                        entries.forEach(
                            entry => {

                                const video =
                                    entry.target;

                                if (
                                    entry.isIntersecting
                                ) {

                                    document
                                        .querySelectorAll(
                                            ".ns-reel-video"
                                        )
                                        .forEach(
                                            other => {

                                                if (
                                                    other !==
                                                    video
                                                ) {
                                                    other.pause();
                                                }

                                            }
                                        );

                                    video
                                        .play()
                                        .catch(
                                            () => {}
                                        );

                                } else {

                                    video.pause();

                                }

                            }
                        );

                    },
                    {
                        threshold:
                            0.7
                    }
                );

            videos.forEach(
                video =>
                    observer.observe(
                        video
                    )
            );
        }
    }

    function toggleReelSound(
        reelId,
        button
    ) {
        const video =
            document.getElementById(
                `ns-video-${reelId}`
            );

        if (!video) {
            return;
        }

        video.muted =
            !video.muted;

        button.textContent =
            video.muted
            ?
            "🔇"
            :
            "🔊";

        if (
            !video.muted
        ) {
            video
                .play()
                .catch(
                    () => {}
                );
        }
    }

    async function likeReel(
        reelId
    ) {
        const user =
            currentUser();

        const db =
            firebaseDB();

        if (
            !user ||
            !db
        ) {
            toast(
                "You must be logged in."
            );
            return;
        }

        try {
            await toggleLike(db, user.uid, "reel", reelId);

            await render(
                "reels"
            );

        } catch (error) {
            console.error(
                "NeoSocial likeReel:",
                error
            );

            toast(
                "Could not update the like."
            );
        }
    }

    async function sharePost(
        postId
    ) {
        const url =
            `${location.origin}/social/post/${postId}`;

        await shareUrl(
            url,
            "NeoSocial post"
        );
    }

    async function shareReel(
        publicId
    ) {
        const url =
            `${location.origin}/social/reel/${publicId}`;

        await shareUrl(
            url,
            "NeoSocial reel"
        );
    }

    async function openReelComments(
        reelId
    ) {
        const reel =
            document.querySelector(
                `[data-reel="${CSS.escape(
                    reelId
                )}"]`
            );

        if (!reel) {
            return;
        }

        const existing =
            reel.querySelector(
                ".ns-reel-comments-overlay"
            );

        if (existing) {
            existing.remove();
            return;
        }

        const comments =
            await getComments(
                "reel",
                reelId
            );

        const overlay =
            document.createElement(
                "div"
            );

        overlay.className =
            "ns-reel-comments-overlay";

        overlay.style.cssText = `
            position:absolute;
            z-index:20;
            left:10px;
            right:10px;
            bottom:10px;
            max-height:55%;
            overflow:auto;
            background:#081419f5;
            border:1px solid #25434b;
            border-radius:18px;
            padding:15px;
        `;

        overlay.innerHTML = `
            <div
                class="ns-topbar">

                <b>
                    Comments
                </b>

                <button
                    class="ns-button"
                    data-close-comments>
                    Close
                </button>

            </div>

            <div
                class="ns-comments-list">

                ${
                    comments.length
                    ?
                    comments
                        .map(
                            renderComment
                        )
                        .join("")
                    :
                    `
                    <p
                        class="ns-muted">
                        No comments yet.
                    </p>
                    `
                }

            </div>

            ${
                currentUser()
                ?
                `
                <div
                    class="ns-comment-form">

                    <input
                        class="ns-input"
                        data-reel-comment-input
                        placeholder="Write a comment..."
                    >

                    <button
                        class="ns-button primary"
                        data-add-reel-comment>
                        Send
                    </button>

                </div>
                `
                :
                `
                <p
                    class="ns-muted">
                    Log in to comment.
                </p>
                `
            }
        `;

        reel.appendChild(
            overlay
        );

        overlay
            .querySelector(
                "[data-close-comments]"
            )
            ?.addEventListener(
                "click",
                () =>
                    overlay.remove()
            );

        overlay
            .querySelector(
                "[data-add-reel-comment]"
            )
            ?.addEventListener(
                "click",
                async () => {

                    const input =
                        overlay.querySelector(
                            "[data-reel-comment-input]"
                        );

                    const success =
                        await addComment(
                            "reel",
                            reelId,
                            input?.value ||
                                ""
                        );

                    if (
                        success
                    ) {
                        overlay.remove();

                        const updatedReel =
                            document.querySelector(
                                `[data-reel="${CSS.escape(
                                    reelId
                                )}"]`
                            );

                        if (
                            updatedReel
                        ) {
                            await openReelComments(
                                reelId
                            );
                        }
                    }
                }
            );

        bindCommentEvents(
            overlay,
            "reel",
            reelId
        );
    }

    /* =========================================================
       CREATE
       ========================================================= */

    function socialHandleChangesUnavailable() {
        return !window.NeoFindFeatures || window.NeoFindFeatures.isDisabled("socialHandles");
    }

    function socialHandleUnavailableMessage() {
        return window.NeoFindFeatures?.message("socialHandles") ||
            "Handle changes are temporarily unavailable while unique handle reservation is moved to a trusted backend.";
    }

    function socialPublicUnavailable() {
        return !window.NeoFindFeatures || window.NeoFindFeatures.isDisabled("socialPublic");
    }

    function socialPublicUnavailableMessage() {
        return window.NeoFindFeatures?.message("socialPublic") ||
            "Public NeoSocial feeds, profiles, comments, publishing and moderation are temporarily unavailable while identity and public data projections are migrated.";
    }

    function renderSocialUnavailable(main) {
        main.innerHTML = `
            <div class="ns-feed">
                <div class="ns-card">
                    <h2>Temporarily unavailable</h2>
                    <p class="ns-muted">${esc(socialPublicUnavailableMessage())}</p>
                </div>
            </div>
        `;
    }

    function reelsPublishingUnavailable() {
        return !window.NeoFindFeatures || window.NeoFindFeatures.isDisabled("reels");
    }

    function reelsUnavailableMessage() {
        return window.NeoFindFeatures?.message("reels") ||
            "Reel publishing is temporarily unavailable while secure upload and moderation are updated.";
    }

    async function renderCreate(
        main
    ) {
        if (socialPublicUnavailable()) return renderSocialUnavailable(main);
        const reelsDisabled = reelsPublishingUnavailable();
        const user =
            currentUser();

        if (!user) {

            main.innerHTML = `
                <div class="ns-feed">

                    <div class="ns-card">

                        <h2>
                            Log in
                        </h2>

                        <p class="ns-muted">
                            You must be logged in to publish.
                        </p>

                    </div>

                </div>
            `;

            return;
        }

        const profile =
            await ensureProfile();

        if (!profile) return renderSocialUnavailable(main);

        if (
            profile.banned
        ) {

            main.innerHTML = `
                <div class="ns-feed">

                    <div class="ns-card">

                        <h2>
                            Account banned
                        </h2>

                        <p class="ns-muted">
                            You cannot currently post on NeoSocial.
                        </p>

                    </div>

                </div>
            `;

            return;
        }

        main.innerHTML = `
            <div
                class="ns-feed">

                <h1>
                    Create
                </h1>

                <div class="ns-card">

                    <h3>
                        New post
                    </h3>

                    <textarea
                        id="ns-post-text"
                        class="ns-textarea"
                        placeholder="What's on your mind?">
                    </textarea>

                    <input
                        id="ns-post-image"
                        class="ns-input"
                        style="margin-top:10px"
                        placeholder="Image URL (optional)"
                    >

                    <button
                        id="ns-publish-post"
                        class="ns-button primary"
                        style="margin-top:10px">
                        Publish post
                    </button>

                </div>

                <div class="ns-card">

                    <h3>
                        New reel
                    </h3>

                    <p class="ns-muted">${reelsDisabled ? esc(reelsUnavailableMessage()) : ""}</p>

                    <input
                        id="ns-reel-file"
                        type="file"
                        class="ns-input"
                        accept="video/*"
                        ${reelsDisabled ? "disabled" : ""}
                    >

                    <textarea
                        id="ns-reel-caption"
                        class="ns-textarea"
                        style="margin-top:10px"
                        placeholder="Reel description"
                        ${reelsDisabled ? "disabled" : ""}>
                    </textarea>

                    <button
                        id="ns-publish-reel"
                        class="ns-button primary"
                        style="margin-top:10px"
                        ${reelsDisabled ? "disabled" : ""}>
                        Publish reel${reelsDisabled ? " (temporarily unavailable)" : ""}
                    </button>

                </div>

            </div>
        `;

        document
            .getElementById(
                "ns-publish-post"
            )
            ?.addEventListener(
                "click",
                publishPost
            );

        document
            .getElementById(
                "ns-publish-reel"
            )
            ?.addEventListener(
                "click",
                publishReel
            );
    }

    async function publishPost() {
        if (socialPublicUnavailable()) {
            toast(socialPublicUnavailableMessage());
            return;
        }
        const user =
            currentUser();

        const db =
            firebaseDB();

        if (
            !user ||
            !db
        ) {
            toast(
                "You must be logged in."
            );
            return;
        }

        const profile =
            await ensureProfile();

        if (!profile) {
            toast(socialPublicUnavailableMessage());
            return;
        }

        if (
            profile.banned
        ) {
            toast(
                "You cannot publish."
            );
            return;
        }

        const text =
            document
                .getElementById(
                    "ns-post-text"
                )
                ?.value
                ?.trim() ||
            "";

        const imageUrl =
            document
                .getElementById(
                    "ns-post-image"
                )
                ?.value
                ?.trim() ||
            "";

        if (
            !text &&
            !imageUrl
        ) {
            toast(
                "Add text or an image."
            );
            return;
        }

        try {

            await db
                .collection(
                    NS.posts
                )
                .add({
                    uid:
                        user.uid,

                    username:
                        profile.username ||
                        "",

                    handle:
                        profile.handle ||
                        "",

                    avatar:
                        profile.avatar ||
                        "",

                    verified:
                        !!profile.verified,

                    text:
                        text,

                    imageUrl:
                        imageUrl,

                    likes:
                        0,

                    comments:
                        0,

                    moderationStatus:
                        "pending",

                    createdAt:
                        serverTimestamp()
                });

            toast(
                "Post submitted for moderation."
            );

            await render(
                "home"
            );

        } catch (error) {
            console.error(
                "NeoSocial publishPost:",
                error
            );

            toast(
                error?.code ===
                    "permission-denied"
                    ?
                    "Post permission denied. Check Firestore Rules."
                    :
                    "Could not publish the post."
            );
        }
    }

    async function publishReel() {
        if (socialPublicUnavailable()) {
            toast(socialPublicUnavailableMessage());
            return;
        }
        if (reelsPublishingUnavailable()) {
            toast(reelsUnavailableMessage());
            return;
        }

        const user =
            currentUser();

        const db =
            firebaseDB();

        const storage =
            firebaseStorage();

        if (!user) {
            toast(
                "You must be logged in."
            );
            return;
        }

        if (!db) {
            toast(
                "Firestore is unavailable."
            );
            return;
        }

        if (!storage) {
            toast(
                "Firebase Storage is unavailable."
            );
            return;
        }

        const profile =
            await ensureProfile();

        if (!profile) {
            toast(socialPublicUnavailableMessage());
            return;
        }

        if (
            profile.banned
        ) {
            toast(
                "You cannot publish."
            );
            return;
        }

        const file =
            document
                .getElementById(
                    "ns-reel-file"
                )
                ?.files
                ?.[0];

        const caption =
            document
                .getElementById(
                    "ns-reel-caption"
                )
                ?.value
                ?.trim() ||
            "";

        if (!file) {
            toast(
                "Choose a video."
            );
            return;
        }

        if (
            !file.type.startsWith(
                "video/"
            )
        ) {
            toast(
                "The selected file is not a video."
            );
            return;
        }

        if (
            file.size >
            MAX_REEL_SIZE
        ) {
            toast(
                "The video can be up to 100 MB."
            );
            return;
        }

        try {

            toast(
                "Uploading reel..."
            );

            const safeName =
                file.name.replace(
                    /[^a-zA-Z0-9._-]/g,
                    "_"
                );

            const storageRef =
                storage.ref(
                    `social/reels/${user.uid}/${Date.now()}-${safeName}`
                );

            await storageRef.put(
                file,
                {
                    contentType:
                        file.type
                }
            );

            const videoUrl =
                await storageRef
                    .getDownloadURL();

            const publicId =
                "NF-R-" +
                Math.random()
                    .toString(36)
                    .slice(2, 10)
                    .toUpperCase();

            await db
                .collection(
                    NS.reels
                )
                .add({
                    uid:
                        user.uid,

                    username:
                        profile.username ||
                        "",

                    handle:
                        profile.handle ||
                        "",

                    avatar:
                        profile.avatar ||
                        "",

                    verified:
                        !!profile.verified,

                    videoUrl:
                        videoUrl,

                    caption:
                        caption,

                    publicId:
                        publicId,

                    likes:
                        0,

                    comments:
                        0,

                    moderationStatus:
                        "pending",

                    createdAt:
                        serverTimestamp()
                });

            toast(
                "Reel submitted for moderation."
            );

            await render(
                "reels"
            );

        } catch (error) {
            console.error(
                "NeoSocial publishReel:",
                error
            );

            toast(
                error?.code ===
                    "storage/unauthorized"
                    ?
                    "Storage permission denied. Check Storage Rules."
                    :
                    "Could not upload the reel."
            );
        }
    }

    /* =========================================================
       PROFILE
       ========================================================= */

    async function renderProfile(
        main
    ) {
        const user =
            currentUser();

        if (!user) {

            main.innerHTML = `
                <div
                    class="ns-feed">

                    <div
                        class="ns-card">

                        <h2>
                            Log in
                        </h2>

                    </div>

                </div>
            `;

            return;
        }

        await renderOwnProfile(
            main
        );
    }

    async function renderOwnProfile(
        main
    ) {
        const user =
            currentUser();

        if (!user) {
            return;
        }

        const profile =
            await getProfile(
                user.uid
            );

        main.innerHTML = `
            <div
                class="ns-feed">

                <div
                    class="ns-card ns-profile-head">

                    <img
                        id="ns-profile-avatar-preview"
                        class="ns-avatar ns-avatar-large"
                        src="${esc(
                            profile.avatar ||
                            user.photoURL ||
                            defaultAvatar()
                        )}"
                        onerror="this.src='${defaultAvatar()}'"
                    >

                    <h2>

                        ${esc(
                            profile.username ||
                            "NeoUser"
                        )}

                        ${
                            profile.verified
                            ?
                            `<span class="ns-verified"></span>`
                            :
                            ""
                        }

                        ${
                            typeof getNeoUserBadgeTypes === "function"
                            ?
                            neoBadgeHtml(
                                getNeoUserBadgeTypes(
                                    user,
                                    Number(
                                        userOrbs ||
                                        localStorage.getItem("userOrbs") ||
                                        0
                                    )
                                )
                            )
                            :
                            ""
                        }

                    </h2>

                    <div
                        class="ns-muted">

                        @${esc(
                            profile.handle ||
                            "user"
                        )}

                    </div>

                    <p>
                        ${esc(
                            profile.bio ||
                            "NeoFind user"
                        )}
                    </p>

                    <div
                        class="ns-profile-stats">

                        <div
                            class="ns-profile-stat">

                            <strong>
                                ${Number(
                                    profile.followers ||
                                    0
                                )}
                            </strong>

                            <span>
                                Followers
                            </span>

                        </div>

                        <div
                            class="ns-profile-stat">

                            <strong>
                                ${Number(
                                    profile.following ||
                                    0
                                )}
                            </strong>

                            <span>
                                Following
                            </span>

                        </div>

                    </div>

                </div>

                <div
                    class="ns-card ns-profile-edit">

                    <h3>
                        Edit profile
                    </h3>

                    <label>
                        Name
                    </label>

                    <input
                        id="ns-edit-username"
                        class="ns-input"
                        value="${esc(
                            profile.username ||
                            "NeoUser"
                        )}"
                        maxlength="40"
                    >

                    <label
                        style="display:block;margin-top:10px">

                        @Handle

                    </label>

                    <input
                        id="ns-edit-handle"
                        class="ns-input"
                        value="${esc(
                            profile.handle ||
                            ""
                        )}"
                        maxlength="25"
                        ${socialHandleChangesUnavailable() ? "disabled" : ""}
                    >

                    <small
                        class="ns-muted">

                        ${socialHandleChangesUnavailable() ? esc(socialHandleUnavailableMessage()) : "Letters, numbers and underscores only."}

                    </small>

                    <label
                        style="display:block;margin-top:10px">

                        Bio

                    </label>

                    <textarea
                        id="ns-edit-bio"
                        class="ns-textarea"
                        maxlength="160"
                        style="min-height:80px">${esc(
                            profile.bio ||
                            ""
                        )}</textarea>

                    <label
                        style="display:block;margin-top:10px">

                        Profile picture

                    </label>

                    <input
                        id="ns-edit-avatar"
                        class="ns-input"
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                    >

                    <button
                        id="ns-save-profile"
                        class="ns-button primary"
                        style="margin-top:12px">

                        Save profile

                    </button>

                </div>

                <div
                    class="ns-card">

                    <h3>
                        My posts
                    </h3>

                    <div
                        id="ns-own-posts">

                        Loading...

                    </div>

                </div>

            </div>
        `;

        const avatarInput =
            document.getElementById(
                "ns-edit-avatar"
            );

        avatarInput?.addEventListener(
            "change",
            async () => {
                const file = avatarInput.files?.[0];
                if (!file) return;

                const validationError = await validateAvatarFile(file);
                if (validationError) {
                    toast(validationError);
                    avatarInput.value = "";
                    return;
                }

                const preview = document.getElementById("ns-profile-avatar-preview");
                if (preview) {
                    if (preview._objectUrl) URL.revokeObjectURL(preview._objectUrl);
                    preview._objectUrl = URL.createObjectURL(file);
                    preview.src = preview._objectUrl;
                }
            }
        );

        document
            .getElementById(
                "ns-save-profile"
            )
            ?.addEventListener(
                "click",
                saveProfile
            );

        const posts =
            await getUserPosts(
                user.uid
            );

        const postsBox =
            document.getElementById(
                "ns-own-posts"
            );

        if (
            postsBox
        ) {
            if (
                posts.length
            ) {

                postsBox.innerHTML =
                    posts
                        .map(
                            renderPost
                        )
                        .join("");

                bindPostEvents(
                    postsBox
                );

            } else {

                postsBox.innerHTML = `
                    <div
                        class="ns-empty">

                        You have not published any posts yet.

                    </div>
                `;
            }
        }
    }

    async function saveProfile() {
        if (socialPublicUnavailable()) {
            toast(socialPublicUnavailableMessage());
            return;
        }
        const user =
            currentUser();

        const db =
            firebaseDB();

        const storage =
            firebaseStorage();

        if (
            !user ||
            !db
        ) {
            toast(
                "You must be logged in."
            );
            return;
        }

        const username =
            document
                .getElementById(
                    "ns-edit-username"
                )
                ?.value
                ?.trim() ||
            "";

        const handle =
            safeHandle(
                document
                    .getElementById(
                        "ns-edit-handle"
                    )
                    ?.value
            );

        const bio =
            document
                .getElementById(
                    "ns-edit-bio"
                )
                ?.value
                ?.trim() ||
            "";

        const avatarFile =
            document
                .getElementById(
                    "ns-edit-avatar"
                )
                ?.files
                ?.[0];

        if (!username) {
            toast(
                "Username is required."
            );
            return;
        }

        if (
            username.length >
            40
        ) {
            toast(
                "Username is too long."
            );
            return;
        }

        if (!handle && !socialHandleChangesUnavailable()) {
            toast(
                "Handle is required."
            );
            return;
        }

        if (
            handle &&
            !/^[a-z0-9_]+$/i.test(
                handle
            )
        ) {
            toast(
                "Handle can only contain letters, numbers and underscores."
            );
            return;
        }

        if (
            handle.length >
            25
        ) {
            toast(
                "Handle is too long."
            );
            return;
        }

        if (avatarFile) {
            const validationError = await validateAvatarFile(avatarFile);
            if (validationError) {
                toast(validationError);
                return;
            }
            if (!storage) {
                toast("Firebase Storage is unavailable.");
                return;
            }
        }

        try {

            toast(
                "Saving profile..."
            );

            const profileRef =
                db
                    .collection(
                        NS.profiles
                    )
                    .doc(
                        user.uid
                    );

            const currentProfile =
                await getProfile(
                    user.uid
                );
            const handleChanged =
                handle !== safeHandle(currentProfile.handle);

            if (handleChanged && socialHandleChangesUnavailable()) {
                toast(socialHandleUnavailableMessage());
                return;
            }

            /*
             * Handle uniqueness.
             */

            if (handleChanged) {

                const handleQuery =
                    await db
                        .collection(
                            NS.profiles
                        )
                        .where(
                            "handle",
                            "==",
                            handle
                        )
                        .limit(10)
                        .get();

                const taken =
                    handleQuery.docs.some(
                        doc =>
                            doc.id !==
                            user.uid
                    );

                if (
                    taken
                ) {
                    toast(
                        "This handle is already taken."
                    );

                    return;
                }
            }

            let avatarUrl =
                currentProfile.avatar ||
                user.photoURL ||
                defaultAvatar();

            /*
             * Upload profile picture.
             */

            if (
                avatarFile
            ) {

                const safeName =
                    avatarFile.name
                        .replace(
                            /[^a-zA-Z0-9._-]/g,
                            "_"
                        );

                const avatarRef =
                    storage.ref(
                        `social/avatars/${user.uid}/${Date.now()}-${safeName}`
                    );

                await avatarRef.put(
                    avatarFile,
                    {
                        contentType:
                            avatarFile.type,
                        cacheControl:
                            "public,max-age=31536000"
                    }
                );

                avatarUrl =
                    await avatarRef
                        .getDownloadURL();
            }

            await profileRef.set(
                {
                    uid:
                        user.uid,

                    username:
                        username,

                    ...(socialHandleChangesUnavailable() ? {} : { handle }),

                    bio:
                        bio,

                    avatar:
                        avatarUrl,

                    updatedAt:
                        serverTimestamp()
                },
                {
                    merge:
                        true
                }
            );

            let authSynchronizationFailed = false;
            try {

                if (
                    typeof user.updateProfile ===
                    "function"
                ) {
                    await user.updateProfile(
                        {
                            displayName:
                                username,

                            photoURL:
                                avatarUrl
                        }
                    );
                }

            } catch (authError) {
                authSynchronizationFailed = true;
                console.warn(
                    "Could not update Firebase Auth profile:",
                    authError
                );
            }

            if (!authSynchronizationFailed) {
                if (typeof trackNeoAdvancementProgress === "function") {
                    trackNeoAdvancementProgress("displayNames");
                }
                const accountName = document.getElementById("accountName");
                if (accountName) accountName.textContent = username;
                if (typeof window.renderGreeting === "function") {
                    window.renderGreeting();
                }
            }

            toast(
                authSynchronizationFailed
                    ? "Profile saved in NeoSocial, but Auth synchronization failed. Save again to retry."
                    : "Profile saved successfully."
            );

            const avatarPreview = document.getElementById("ns-profile-avatar-preview");
            if (avatarPreview?._objectUrl) {
                URL.revokeObjectURL(avatarPreview._objectUrl);
                avatarPreview._objectUrl = "";
            }

            await render(
                "profile"
            );

        } catch (error) {

            console.error(
                "NeoSocial saveProfile:",
                error
            );

            toast(
                error?.code ===
                    "storage/unauthorized"
                    ?
                    "Profile picture upload denied by Storage Rules."
                    :
                    error?.code ===
                        "permission-denied"
                        ?
                        "Profile update denied by Firestore Rules."
                        :
                        error?.message ||
                        "Could not save the profile."
            );
        }
    }

    /* =========================================================
       PUBLIC USER PROFILE
       ========================================================= */

    async function renderUserProfile(
        uid
    ) {
        const main =
            document.getElementById(
                "ns-main"
            );

        if (
            !main ||
            !uid
        ) {
            return;
        }

        if (socialPublicUnavailable() && currentUser()?.uid !== uid) {
            return renderSocialUnavailable(main);
        }

        const profile =
            await getProfile(
                uid
            );

        if (
            !profile?.uid
        ) {
            toast(
                "User not found."
            );
            return;
        }

        const user =
            currentUser();

        const ownProfile =
            user?.uid ===
            uid;

        const following =
            ownProfile
            ?
            false
            :
            await isFollowing(
                uid
            );

        main.innerHTML = `
            <div
                class="ns-feed">

                <button
                    class="ns-button ns-back"
                    id="ns-profile-back">
                    ← Back
                </button>

                <div
                    class="ns-card ns-profile-head">

                    <img
                        class="ns-avatar ns-avatar-large"
                        src="${esc(
                            profile.avatar ||
                            defaultAvatar()
                        )}"
                        onerror="this.src='${defaultAvatar()}'"
                    >

                    <h2>

                        ${esc(
                            profile.username ||
                            "NeoUser"
                        )}

                        ${
                            profile.verified
                            ?
                            `<span class="ns-verified"></span>`
                            :
                            ""
                        }

                    </h2>

                    <div
                        class="ns-muted">

                        @${esc(
                            profile.handle ||
                            "user"
                        )}

                    </div>

                    <p>

                        ${esc(
                            profile.bio ||
                            "NeoFind user"
                        )}

                    </p>

                    <div
                        class="ns-profile-stats">

                        <div
                            class="ns-profile-stat">

                            <strong>

                                ${Number(
                                    profile.followers ||
                                    0
                                )}

                            </strong>

                            <span>
                                Followers
                            </span>

                        </div>

                        <div
                            class="ns-profile-stat">

                            <strong>

                                ${Number(
                                    profile.following ||
                                    0
                                )}

                            </strong>

                            <span>
                                Following
                            </span>

                        </div>

                    </div>

                    <div
                        class="ns-follow-row">

                        ${
                            ownProfile
                            ?
                            `
                            <button
                                class="ns-button primary"
                                id="ns-edit-own-profile">

                                Edit profile

                            </button>
                            `
                            :
                            user
                            ?
                            `
                            <button
                                class="ns-button ${
                                    following
                                    ?
                                    "following"
                                    :
                                    "primary"
                                }"
                                id="ns-follow-user">

                                ${
                                    following
                                    ?
                                    "Following"
                                    :
                                    "Follow"
                                }

                            </button>
                            `
                            :
                            ""
                        }

                        <button
                            class="ns-action-icon"
                            id="ns-share-user"
                            title="Share profile">

                            ↗️

                        </button>

                    </div>

                </div>

                <div
                    class="ns-card">

                    <h3>
                        Posts
                    </h3>

                    <div
                        id="ns-user-posts">

                        Loading...

                    </div>

                </div>

            </div>
        `;

        document
            .getElementById(
                "ns-profile-back"
            )
            ?.addEventListener(
                "click",
                () =>
                    render(
                        "search"
                    )
            );

        document
            .getElementById(
                "ns-edit-own-profile"
            )
            ?.addEventListener(
                "click",
                () =>
                    render(
                        "profile"
                    )
            );

        document
            .getElementById(
                "ns-follow-user"
            )
            ?.addEventListener(
                "click",
                async () => {

                    if (
                        following
                    ) {

                        await unfollowUser(
                            uid
                        );

                    } else {

                        await followUser(
                            uid
                        );

                    }
                }
            );

        document
            .getElementById(
                "ns-share-user"
            )
            ?.addEventListener(
                "click",
                () =>
                    shareUrl(
                        `${location.origin}/social/user/${encodeURIComponent(
                            profile.handle ||
                            uid
                        )}`,
                        `${profile.username || "NeoSocial"}`
                    )
            );

        const posts =
            await getUserPosts(
                uid
            );

        const postsBox =
            document.getElementById(
                "ns-user-posts"
            );

        if (!postsBox) {
            return;
        }

        if (!posts.length) {

            postsBox.innerHTML = `
                <div
                    class="ns-empty">

                    This user has no posts yet.

                </div>
            `;

            return;
        }

        postsBox.innerHTML =
            posts
                .map(
                    renderPost
                )
                .join("");

        bindPostEvents(
            postsBox
        );
    }

    async function getUserPosts(
        uid
    ) {
        const db =
            firebaseDB();

        if (
            !db ||
            !uid
        ) {
            return [];
        }

        try {
            const canViewAllStatuses =
                uid === currentUser()?.uid ||
                isAdmin();

            let query =
                db
                    .collection(
                        NS.posts
                    )
                    .where(
                        "uid",
                        "==",
                        uid
                    );

            if (!canViewAllStatuses) {
                query = query.where(
                    "moderationStatus",
                    "==",
                    "approved"
                );
            }

            const result =
                await query
                    .limit(100)
                    .get();

            return result.docs
                .map(doc => ({
                    id:
                        doc.id,
                    ...doc.data()
                }))
                .filter(post =>
                    canViewAllStatuses ||
                    post.moderationStatus === "approved"
                )
                .sort(
                    (a, b) =>
                        getTimestamp(
                            b.createdAt
                        ) -
                        getTimestamp(
                            a.createdAt
                        )
                );

        } catch (error) {
            console.error(
                "NeoSocial getUserPosts:",
                error
            );

            return [];
        }
    }

    /* =========================================================
       SEARCH
       ========================================================= */

    function renderSearch(
        main
    ) {
        main.innerHTML = `
            <div
                class="ns-feed">

                <h1>
                    Search
                </h1>

                <input
                    id="ns-search-input"
                    class="ns-input"
                    placeholder="@handle or username"
                    autocomplete="off"
                >

                <div
                    id="ns-search-results">
                </div>

            </div>
        `;

        document
            .getElementById(
                "ns-search-input"
            )
            ?.addEventListener(
                "input",
                searchUsers
            );
    }

    async function searchUsers(
        event
    ) {
        if (socialPublicUnavailable() && !isAdmin()) return;
        const query =
            event.target.value
                .trim()
                .toLowerCase()
                .replace(
                    /^@/,
                    ""
                );

        const result =
            document.getElementById(
                "ns-search-results"
            );

        if (!result) {
            return;
        }

        if (!query) {

            result.innerHTML =
                "";

            return;
        }

        const profiles =
            await getDocs(
                NS.profiles
            );

        const filtered =
            profiles.filter(
                profile => {

                    const username =
                        String(
                            profile.username ||
                            ""
                        )
                            .toLowerCase();

                    const handle =
                        String(
                            profile.handle ||
                            ""
                        )
                            .toLowerCase();

                    return (
                        username.includes(
                            query
                        ) ||
                        handle.includes(
                            query
                        )
                    );
                }
            );

        result.innerHTML =
            filtered.length
            ?
            filtered
                .map(
                    profile => `
                        <div
                            class="ns-card">

                            <div
                                class="ns-row">

                                <img
                                    class="ns-avatar ns-avatar-clickable"
                                    data-open-profile="${esc(
                                        profile.uid ||
                                        profile.id
                                    )}"
                                    src="${esc(
                                        profile.avatar ||
                                        defaultAvatar()
                                    )}"
                                    onerror="this.src='${defaultAvatar()}'"
                                >

                                <div
                                    style="flex:1">

                                    <b
                                        class="ns-clickable"
                                        data-open-profile="${esc(
                                            profile.uid ||
                                            profile.id
                                        )}">

                                        ${esc(
                                            profile.username ||
                                            "NeoUser"
                                        )}

                                        ${
                                            profile.verified
                                            ?
                                            `<span class="ns-verified"></span>`
                                            :
                                            ""
                                        }

                                    </b>

                                    <div
                                        class="ns-muted">

                                        @${esc(
                                            profile.handle ||
                                            "user"
                                        )}

                                    </div>

                                    <div
                                        class="ns-muted">

                                        ${Number(
                                            profile.followers ||
                                            0
                                        )}
                                        followers

                                    </div>

                                </div>

                                <div
                                    class="ns-user-result-actions">

                                    ${
                                        currentUser() &&
                                        currentUser()
                                            .uid !==
                                            profile.uid
                                        ?
                                        `
                                        <button
                                            class="ns-button primary"
                                            data-search-follow="${esc(
                                                profile.uid
                                            )}">

                                            Follow

                                        </button>
                                        `
                                        :
                                        ""
                                    }

                                </div>

                            </div>

                        </div>
                    `
                )
                .join("")
            :
            `
            <div
                class="ns-card">

                <p
                    class="ns-muted">

                    No users found.

                </p>

            </div>
            `;

        result
            .querySelectorAll(
                "[data-open-profile]"
            )
            .forEach(
                element => {

                    element.addEventListener(
                        "click",
                        () =>
                            renderUserProfile(
                                element
                                    .dataset
                                    .openProfile
                            )
                    );

                }
            );

        result
            .querySelectorAll(
                "[data-search-follow]"
            )
            .forEach(
                button => {

                    button.addEventListener(
                        "click",
                        async event => {

                            event.stopPropagation();

                            const targetUid =
                                button
                                    .dataset
                                    .searchFollow;

                            const following =
                                await isFollowing(
                                    targetUid
                                );

                            if (
                                following
                            ) {

                                await unfollowUser(
                                    targetUid
                                );

                            } else {

                                await followUser(
                                    targetUid
                                );

                            }

                            const input =
                                document.getElementById(
                                    "ns-search-input"
                                );

                            if (
                                input
                            ) {
                                await searchUsers({
                                    target:
                                        input
                                });
                            }
                        }
                    );

                }
            );
    }


    /* =========================================================
       NEOSOCIAL DEMO DATA + MODERATION QUEUE
       ========================================================= */

    const DEMO_SEED_MARKER = "NEOSOCIAL_DEMO_SEED_V1";

    const DEMO_AUTHORS = [
        ["PixelFox","pixelfox"],["KubaCraft","kubacraft"],["LenaTech","lenatech"],
        ["MatiPlay","matiplay"],["NelaDraws","neladraws"],["BytePilot","bytepilot"],
        ["OlekBuilds","olekbuilds"],["MilaWorld","milaworld"],["CraftyCat","craftycat"],
        ["NovaGamer","novagamer"],["ZuziaOnline","zuziaonline"],["BlockMaster","blockmaster"],
        ["EchoPixel","echopixel"],["TomekDev","tomekdev"],["BlueComet","bluecomet"],
        ["AriStudio","aristudio"],["FrostByte","frostbyte"],["MikoPlay","mikoplay"],
        ["LunaBuild","lunabuild"],["QuestKid","questkid"],["NeoRider","neorider"],
        ["CloudyFox","cloudyfox"],["CraftNova","craftnova"],["PixelMango","pixelmango"],
        ["GameOrbit","gameorbit"]
    ];

    const DEMO_POST_TEXTS = [
        "Dzisiaj zbudowałem małą bazę w Minecraft. Jaki następny projekt?",
        "Mój ranking gier zmienia się co tydzień. Co teraz gracie?",
        "Testuję nowy układ pulpitu. Minimalizm czy dużo widżetów?",
        "Znalazłem świetny seed do spokojnego survivalu.",
        "Wieczór z dobrą muzyką i projektem programistycznym.",
        "Jaki był wasz pierwszy świat w Minecraft?",
        "Mały postęp w nauce JavaScript. Dzisiaj funkcje!",
        "Czy ktoś jeszcze kolekcjonuje stare karty i gadżety?",
        "Zrobiłem własną ikonę do projektu. Wersja druga jest lepsza?",
        "Weekendowy plan: budowanie, testowanie i odpoczynek.",
        "Najlepsza rzecz w grach sandboxowych? Wolność tworzenia.",
        "Próbuję nauczyć się kilku zwrotów po francusku.",
        "Nowy pomysł na mapę: opuszczona stacja badawcza.",
        "Dzisiaj polecam odkrywanie małych, niezależnych gier.",
        "Czy wolicie grać solo, czy ze znajomymi?",
        "Mój projekt dostał dziś małą aktualizację.",
        "Zrobiłem porządek w folderach. Satysfakcja 10/10.",
        "Który biom Minecrafta ma najlepszy klimat?",
        "Krótka przerwa od ekranu, potem wracam do kodowania.",
        "Podzielcie się pomysłami na kreatywne budowle."
    ];

    const DEMO_PENDING_TEXTS = [
        ["spam","SUPER OFERTA!!! Kliknij podejrzany link i odbierz darmowe nagrody!!!"],
        ["harassment","Nikt nie chce oglądać twoich postów. Przestań tu publikować."],
        ["misinformation","FAKT: wyłączenie Wi-Fi sprawia, że komputer działa dwa razy szybciej. (To nieprawda)"],
        ["impersonation","Oficjalne konto administratora NeoFind. Podaj hasło, aby odebrać odznakę."],
        ["inappropriate","Obrażanie innych użytkowników i wyśmiewanie ich zainteresowań."],
        ["spam","DARMOWE PREMIUM DLA KAŻDEGO!!! Powtarzam: kliknij mój profil!!!"],
        ["harassment","Ten użytkownik jest beznadziejny i powinien zniknąć z tej społeczności."],
        ["misinformation","Fałszywa wiadomość: NeoFind zamyka wszystkie konta jutro."],
        ["spam","Zarabiaj natychmiast! Gwarantowany zysk bez żadnego ryzyka!"],
        ["inappropriate","Wulgarny komentarz atakujący konkretną osobę."],
        ["impersonation","Jestem twórcą NeoFind. Wyślij mi swoje dane logowania."],
        ["harassment","Seria obraźliwych komentarzy skierowanych do innego twórcy."],
        ["misinformation","Nieprawdziwa informacja przedstawiona jako oficjalny komunikat."],
        ["spam","Reklama powtarzana wielokrotnie, niezwiązana z tematem społeczności."],
        ["inappropriate","Treść niezgodna z zasadami bezpiecznej społeczności."]
    ];

    function demoAuthor(index) {
        const author = DEMO_AUTHORS[index % DEMO_AUTHORS.length];
        return { username: author[0], handle: author[1], uid: "neosocial_demo_user_" + (index % DEMO_AUTHORS.length + 1), avatar: DEFAULT_AVATAR, verified: false };
    }

    async function seedNeoSocialDemoData() {
        if (!isOwner()) { toast("Only the NeoFind owner can create demo data."); return; }
        const db = firebaseDB();
        if (!db) { toast("Firebase database is unavailable."); return; }
        const marker = db.collection(NS.moderation).doc("demo_seed_v1");
        const markerSnap = await marker.get();
        if (markerSnap.exists) { toast("Demo data has already been created."); return; }
        if (!confirm("Create 150 demo posts? Inappropriate examples will go only to the admin moderation queue.")) return;

        try {
            const batch = db.batch();
            const now = Date.now();
            for (let i = 0; i < 150; i++) {
                const author = demoAuthor(i);
                const pending = i < 15;
                const post = {
                    ...author, text: pending ? DEMO_PENDING_TEXTS[i][1] : "[DEMO] " + DEMO_POST_TEXTS[i % DEMO_POST_TEXTS.length] + (i >= DEMO_POST_TEXTS.length ? " (wariant " + (i + 1) + ")" : ""),
                    likes: (i * 17 + 23) % 481, comments: (i * 7 + 3) % 46,
                    createdAt: new Date(now - i * 3600000),
                    demoContent: true,
                    moderationStatus: pending ? "pending" : "approved",
                    moderationCategory: pending ? DEMO_PENDING_TEXTS[i][0] : null
                };
                batch.set(db.collection(NS.posts).doc("demo_post_" + String(i + 1).padStart(3,"0")), post);
            }
            batch.set(marker, { key: DEMO_SEED_MARKER, createdAt: serverTimestamp(), posts: 150, reels: 0, pendingPosts: 15, pendingReels: 0 });
            await batch.commit();
            toast("Created 150 demo posts. 15 are waiting in moderation.");
            await render("admin");
        } catch (error) {
            console.error("NeoSocial demo seed failed:", error);
            toast("Could not create demo data. Check Firestore permissions.");
        }
    }

    async function moderateDemoItem(type, id, action) {
        if (!isAdmin()) { toast("Administrator access required."); return; }
        const collection = type === "reel" ? NS.reels : NS.posts;
        const db = firebaseDB();
        if (!db || !id) return;
        try {
            if (action === "approve") {
                await db.collection(collection).doc(id).set({ moderationStatus: "approved", moderatedAt: serverTimestamp(), moderatedBy: currentUser()?.uid || "" }, { merge: true });
                toast("Content approved and published.");
            } else {
                if (!confirm("Delete this demo item permanently?")) return;
                await db.collection(collection).doc(id).delete();
                toast("Content deleted.");
            }
            await render("admin");
        } catch (error) {
            console.error("NeoSocial moderation action failed:", error);
            toast("Moderation action failed. Check Firestore permissions.");
        }
    }

    function renderModerationItem(item, type) {
        const label = type === "reel" ? "REEL" : "POST";
        return `
            <div class="ns-card" style="margin:9px 0">
                <div class="ns-row" style="justify-content:space-between">
                    <b>${label} · @${esc(item.handle || "demo")}</b>
                    <span class="ns-muted">${esc(item.moderationCategory || "review")}</span>
                </div>
                <p style="white-space:pre-wrap">${esc(item.text || item.caption || "")}</p>
                <div class="ns-actions">
                    <button class="ns-button primary" data-demo-approve="${esc(type)}|${esc(item.id)}">Approve & publish</button>
                    <button class="ns-button danger" data-demo-delete="${esc(type)}|${esc(item.id)}">Delete</button>
                </div>
            </div>`;
    }

    /* =========================================================
       ADMIN
       ========================================================= */

    async function renderAdmin(
        main
    ) {
        if (
            !isAdmin()
        ) {

            main.innerHTML = `
                <div
                    class="ns-feed">

                    <div
                        class="ns-card">

                        <h2>
                            Access denied
                        </h2>

                        <p
                            class="ns-muted">

                            This section is available only
                            to NeoFind administrators.

                        </p>

                    </div>

                </div>
            `;

            return;
        }

        const profiles =
            await getDocs(
                NS.profiles
            );

        const posts =
            await getDocs(
                NS.posts
            );

        const reels =
            await getDocs(NS.reels);

        const pendingPosts = posts.filter(item => item.moderationStatus === "pending");
        const pendingReels = reels.filter(item => item.moderationStatus === "pending");

        main.innerHTML = `
            <div
                class="ns-feed">

                <h1>
                    NeoSocial Admin
                </h1>

                <div
                    class="ns-card">

                    <p
                        class="ns-muted">

                        Signed in as:
                        ${esc(
                            currentUser()?.email ||
                            ""
                        )}

                    </p>

                    ${
                        isOwner()
                        ?
                        `
                        <p>
                            <b>
                                Owner access
                            </b>
                        </p>
                        `
                        :
                        `
                        <p>
                            <b>
                                Administrator access
                            </b>
                        </p>
                        `
                    }

                </div>

                <div
                    class="ns-admin-grid">

                    <div
                        class="ns-stat">

                        Users

                        <strong>
                            ${profiles.length}
                        </strong>

                    </div>

                    <div
                        class="ns-stat">

                        Posts

                        <strong>
                            ${posts.length}
                        </strong>

                    </div>

                    <div
                        class="ns-stat">

                        Reels

                        <strong>
                            ${reels.length}
                        </strong>

                    </div>

                </div>

                <div
                    class="ns-card">

                    <h3>
                        Verify creator
                    </h3>

                    <p
                        class="ns-muted">

                        Verification belongs to
                        the creator profile,
                        not to a post or reel.

                    </p>

                    <input
                        id="ns-verify-email"
                        class="ns-input"
                        placeholder="Creator email"
                    >

                    <button
                        id="ns-verify"
                        class="ns-button primary"
                        style="margin-top:10px">

                        Verify creator

                    </button>

                </div>

                ${isOwner() ? `
                <div class="ns-card">
                    <h3>Demo content generator</h3>
                    <p class="ns-muted">Creates 150 sample posts with fictional accounts and simulated engagement. Inappropriate examples are kept private in the moderation queue. Reel publishing is temporarily unavailable.</p>
                    <button class="ns-button primary" id="ns-seed-demo">Generate 150 demo posts</button>
                </div>` : ""}

                <div class="ns-card">
                    <h3>Moderation queue · ${pendingPosts.length + pendingReels.length}</h3>
                    <p class="ns-muted">Pending content is hidden from the public feed and reels. Approving publishes it; deleting removes it.</p>
                    ${pendingPosts.map(item => renderModerationItem(item, "post")).join("")}
                    ${pendingReels.map(item => renderModerationItem(item, "reel")).join("")}
                    ${pendingPosts.length + pendingReels.length ? "" : '<p class="ns-muted">The moderation queue is empty.</p>'}
                </div>

                <div
                    class="ns-card">

                    <h3>
                        User moderation
                    </h3>

                    ${
                        profiles.length
                        ?
                        profiles
                            .map(
                                renderAdminUser
                            )
                            .join("")
                        :
                        `
                        <p
                            class="ns-muted">

                            No profiles.

                        </p>
                        `
                    }

                </div>

            </div>
        `;

        document
            .getElementById(
                "ns-verify"
            )
            ?.addEventListener(
                "click",
                verifyByEmail
            );

        document.getElementById("ns-seed-demo")?.addEventListener("click", seedNeoSocialDemoData);
        main.querySelectorAll("[data-demo-approve]").forEach(button => button.addEventListener("click", () => {
            const [type, id] = button.dataset.demoApprove.split("|");
            moderateDemoItem(type, id, "approve");
        }));
        main.querySelectorAll("[data-demo-delete]").forEach(button => button.addEventListener("click", () => {
            const [type, id] = button.dataset.demoDelete.split("|");
            moderateDemoItem(type, id, "delete");
        }));

        main
            .querySelectorAll(
                "[data-warning]"
            )
            .forEach(
                button => {

                    button.addEventListener(
                        "click",
                        () =>
                            giveWarning(
                                button
                                    .dataset
                                    .warning
                            )
                    );

                }
            );

        main
            .querySelectorAll(
                "[data-ban]"
            )
            .forEach(
                button => {

                    button.addEventListener(
                        "click",
                        () =>
                            toggleBan(
                                button
                                    .dataset
                                    .ban
                            )
                    );

                }
            );

        main
            .querySelectorAll(
                "[data-unverify]"
            )
            .forEach(
                button => {

                    button.addEventListener(
                        "click",
                        () =>
                            unverifyUser(
                                button
                                    .dataset
                                    .unverify
                            )
                    );

                }
            );

        main
            .querySelectorAll(
                "[data-admin-profile]"
            )
            .forEach(
                button => {

                    button.addEventListener(
                        "click",
                        () =>
                            renderUserProfile(
                                button
                                    .dataset
                                    .adminProfile
                            )
                    );

                }
            );
    }

    function renderAdminUser(
        profile
    ) {
        const uid =
            profile.uid ||
            profile.id;

        return `
            <div
                class="ns-card"
                style="margin:8px 0">

                <div
                    class="ns-row">

                    <img
                        class="ns-avatar ns-avatar-clickable"
                        src="${esc(
                            profile.avatar ||
                            defaultAvatar()
                        )}"
                        data-admin-profile="${esc(
                            uid
                        )}"
                        onerror="this.src='${defaultAvatar()}'"
                    >

                    <div
                        style="flex:1">

                        <b
                            class="ns-clickable"
                            data-admin-profile="${esc(
                                uid
                            )}">

                            ${esc(
                                profile.username ||
                                "NeoUser"
                            )}

                            ${
                                profile.verified
                                ?
                                `<span class="ns-verified"></span>`
                                :
                                ""
                            }

                        </b>

                        <div
                            class="ns-muted">

                            @${esc(
                                profile.handle ||
                                "user"
                            )}

                        </div>

                        <div
                            class="ns-muted">

                            Followers:
                            ${Number(
                                profile.followers ||
                                0
                            )}

                            ·

                            Following:
                            ${Number(
                                profile.following ||
                                0
                            )}

                        </div>

                        <div
                            class="ns-muted">

                            Warnings:
                            ${Number(
                                profile.warnings ||
                                0
                            )}/3

                            ·

                            ${
                                profile.banned
                                ?
                                "BANNED"
                                :
                                "Active"
                            }

                        </div>

                    </div>

                </div>

                <div
                    class="ns-actions">

                    ${
                        profile.verified
                        ?
                        `
                        <button
                            class="ns-button"
                            data-unverify="${esc(
                                uid
                            )}">

                            Remove verification

                        </button>
                        `
                        :
                        ""
                    }

                    <button
                        class="ns-button"
                        data-warning="${esc(
                            uid
                        )}">

                        Warning

                    </button>

                    <button
                        class="ns-button danger"
                        data-ban="${esc(
                            uid
                        )}">

                        ${
                            profile.banned
                            ?
                            "Unban"
                            :
                            "Ban"
                        }

                    </button>

                </div>

            </div>
        `;
    }

    /* =========================================================
       VERIFICATION
       ========================================================= */

    async function verifyByEmail() {
        if (
            !isAdmin()
        ) {
            toast(
                "Administrator access required."
            );
            return;
        }

        const db =
            firebaseDB();

        if (!db) {
            toast(
                "Firestore is unavailable."
            );
            return;
        }

        const input =
            document.getElementById(
                "ns-verify-email"
            );

        const email =
            normalizeEmail(
                input?.value
            );

        if (!email) {
            toast(
                "Enter an email address."
            );
            return;
        }

        try {

            const result =
                await db
                    .collection(
                        "users"
                    )
                    .where(
                        "email",
                        "==",
                        email
                    )
                    .limit(1)
                    .get();

            if (
                result.empty
            ) {
                toast(
                    "User not found."
                );
                return;
            }

            await db
                .collection(
                    NS.profiles
                )
                .doc(
                    result.docs[0].id
                )
                .set(
                    {
                        verified:
                            true,

                        verifiedAt:
                            serverTimestamp(),

                        verifiedBy:
                            currentUser()
                                ?.uid ||
                            ""
                    },
                    {
                        merge:
                            true
                    }
                );

            toast(
                "Creator verified."
            );

            await render(
                "admin"
            );

        } catch (error) {
            console.error(
                "NeoSocial verifyByEmail:",
                error
            );

            toast(
                error?.code ===
                    "permission-denied"
                    ?
                    "Verification denied by Firestore Rules."
                    :
                    "Verification error."
            );
        }
    }

    async function unverifyUser(
        uid
    ) {
        if (
            !isAdmin()
        ) {
            return;
        }

        const db =
            firebaseDB();

        if (
            !db ||
            !uid
        ) {
            return;
        }

        try {

            await db
                .collection(
                    NS.profiles
                )
                .doc(
                    uid
                )
                .set(
                    {
                        verified:
                            false,

                        verifiedAt:
                            null,

                        verifiedBy:
                            ""
                    },
                    {
                        merge:
                            true
                    }
                );

            toast(
                "Verification removed."
            );

            await render(
                "admin"
            );

        } catch (error) {
            console.error(
                "NeoSocial unverifyUser:",
                error
            );

            toast(
                "Could not remove verification."
            );
        }
    }

    /* =========================================================
       WARNINGS
       ========================================================= */

    async function giveWarning(
        uid
    ) {
        if (
            !isAdmin()
        ) {
            return;
        }

        const db =
            firebaseDB();

        if (
            !db ||
            !uid
        ) {
            return;
        }

        try {

            const ref =
                db
                    .collection(
                        NS.profiles
                    )
                    .doc(
                        uid
                    );

            const snap =
                await ref.get();

            if (
                !snap.exists
            ) {
                toast(
                    "User not found."
                );
                return;
            }

            const data =
                snap.data();

            const warnings =
                Number(
                    data.warnings ||
                    0
                ) + 1;

            const update = {
                warnings:
                    warnings
            };

            if (
                warnings >= 3
            ) {

                update.banned =
                    true;

                update.banReason =
                    "Automatic ban after 3 warnings.";

                update.bannedAt =
                    serverTimestamp();
            }

            await ref.set(
                update,
                {
                    merge:
                        true
                }
            );

            await db
                .collection(
                    NS.moderation
                )
                .add({
                    uid:
                        uid,

                    type:
                        warnings >= 3
                        ?
                        "ban"
                        :
                        "warning",

                    warningNumber:
                        warnings,

                    moderator:
                        currentUser()
                            ?.email ||
                        "",

                    createdAt:
                        serverTimestamp()
                });

            toast(
                warnings >= 3
                ?
                "3 warnings. User has been banned."
                :
                `Warning ${warnings}/3`
            );

            await render(
                "admin"
            );

        } catch (error) {
            console.error(
                "NeoSocial giveWarning:",
                error
            );

            toast(
                "Could not issue the warning."
            );
        }
    }

    /* =========================================================
       BAN
       ========================================================= */

    async function toggleBan(
        uid
    ) {
        if (
            !isAdmin()
        ) {
            return;
        }

        const db =
            firebaseDB();

        if (
            !db ||
            !uid
        ) {
            return;
        }

        const targetProfile =
            await getProfile(
                uid
            );

        if (
            OWNER_EMAILS
                .map(normalizeEmail)
                .includes(
                    normalizeEmail(
                        (await db
                            .collection("users")
                            .doc(uid)
                            .get())
                            .data()
                            ?.email
                    )
                )
        ) {
            toast(
                "The owner cannot be banned."
            );
            return;
        }

        try {

            const ref =
                db
                    .collection(
                        NS.profiles
                    )
                    .doc(
                        uid
                    );

            const snap =
                await ref.get();

            if (
                !snap.exists
            ) {
                toast(
                    "User not found."
                );
                return;
            }

            const data =
                snap.data();

            const banned =
                !Boolean(
                    data.banned
                );

            const batch = db.batch();
            batch.set(ref, {
                banned,
                banReason: banned ? "Administrator decision." : "",
                bannedAt: banned ? serverTimestamp() : null
            }, { merge: true });
            batch.set(db.collection(NS.moderation).doc(), {
                uid,
                type: banned ? "ban" : "unban",
                moderator: currentUser()?.email || "",
                createdAt: serverTimestamp()
            });
            await batch.commit();

            toast(
                banned
                ?
                "User banned."
                :
                "User unbanned."
            );

            await render(
                "admin"
            );

        } catch (error) {
            console.error(
                "NeoSocial toggleBan:",
                error
            );

            toast(
                "Moderation error."
            );
        }
    }

    /* =========================================================
       DELETE POST
       ========================================================= */

    async function deletePost(
        postId
    ) {
        if (
            !isAdmin()
        ) {
            toast(
                "Administrator access required."
            );
            return;
        }

        const db =
            firebaseDB();

        if (
            !db ||
            !postId
        ) {
            return;
        }

        if (
            !confirm(
                "Are you sure you want to delete this post?"
            )
        ) {
            return;
        }

        try {

            await db
                .collection(
                    NS.posts
                )
                .doc(
                    postId
                )
                .delete();

            toast(
                "Post deleted."
            );

            await render(
                "home"
            );

        } catch (error) {
            console.error(
                "NeoSocial deletePost:",
                error
            );

            toast(
                "Could not delete the post."
            );
        }
    }

    /* =========================================================
       PUBLIC API
       ========================================================= */

    window.neoSocialToast =
        toast;

    window.neoSocialPage =
        render;

    window.neoSocialIsAdmin =
        isAdmin;

    window.neoSocialIsOwner =
        isOwner;

    window.neoSocialFollow =
        followUser;

    window.neoSocialUnfollow =
        unfollowUser;

    window.neoSocialOpenProfile =
        renderUserProfile;

    window.openNeoSocialProfile =
        async function () {
            try {
                createRoot();
                injectCSS();
                updateAdminVisibility();

                const root = document.getElementById(NS.root);
                if (!root) throw new Error("NeoSocial root is unavailable.");
                root.classList.add("ns-open");

                if (currentUser()) {
                    await ensureProfile();
                }
                await render("profile");
                return { ok: true };
            } catch (error) {
                console.error("NeoSocial profile open:", error);
                toast("Could not open your NeoSocial profile. " + String(error && error.message || error).slice(0, 300));
                return { ok: false, error };
            }
        };

    window.openNeoSocial =
        async function () {

            createRoot();
            injectCSS();
            updateAdminVisibility();

            const root =
                document.getElementById(
                    NS.root
                );

            if (!root) {
                return;
            }

            root.classList.add(
                "ns-open"
            );

            if (
                currentUser()
            ) {
                try {

                    await ensureProfile();

                } catch (error) {

                    console.error(
                        "NeoSocial profile initialization:",
                        error
                    );
                }
            }

            await render(
                "home"
            );
        };

    window.closeNeoSocial =
        closeSocial;

    /* =========================================================
       INITIALIZATION
       ========================================================= */

    if (
        document.readyState ===
        "loading"
    ) {

        document.addEventListener(
            "DOMContentLoaded",
            () => {

                createRoot();
                injectCSS();
                updateAdminVisibility();

            }
        );

    } else {

        createRoot();
        injectCSS();
        updateAdminVisibility();

    }

})();
