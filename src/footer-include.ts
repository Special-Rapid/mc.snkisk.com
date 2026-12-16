function renderFooterLinks(footerTarget: HTMLElement) {
    let raw = footerTarget.dataset['footerLinks'];
    const linksContainer = footerTarget.querySelector<HTMLElement>(".footer-links");

    if (!linksContainer) return;

    linksContainer.innerHTML = "";

    // Backward compatibility for older attributes on existing pages.
    if (!raw && footerTarget.dataset['footerLinkText'] && footerTarget.dataset['footerLinkHref']) {
        raw = JSON.stringify([
            {
                text: footerTarget.dataset['footerLinkText'],
                href: footerTarget.dataset['footerLinkHref'],
            },
        ]);
    }

    if (!raw) {
        linksContainer.style.display = "none";
        return;
    }

    try {
        const links = parseSiteFooterLinks(raw);

        if (!Array.isArray(links) || links.length === 0) {
            linksContainer.style.display = "none";
            return;
        }

        const validLinks = links.filter((item) => {
            return item && item.href && item.text && isSafeUrl(item.href);
        });

        if (validLinks.length === 0) {
            linksContainer.style.display = "none";
            return;
        }

        linksContainer.style.display = "";

        validLinks.forEach((item, index) => {
            const a = document.createElement("a");
            applySafeLink(a, item);
            if (a.style.display !== "none") {
                linksContainer.appendChild(a);

                if (index < validLinks.length - 1) {
                    linksContainer.appendChild(document.createTextNode(" | "));
                }
            }
        });
    } catch (error) {
        console.error("Invalid data-footer-links:", error);
        linksContainer.style.display = "none";
    }
}

function syncFooterStatus() {
    const root = document.documentElement;
    document.querySelectorAll<HTMLElement>('footer snkisk-status[service="minecraft"]').forEach((node) => {
        node.lang = root.lang || "ja";
        node.setAttribute("theme", root.dataset['colorScheme'] || "auto");
    });
}

function loadFooterStatus(target: HTMLElement) {
    if (location.origin !== "https://mc.snkisk.com") return;
    const link = target.querySelector('footer a[href="https://status.snkisk.com/"]');
    if (!link || target.querySelector("snkisk-status")) return;
    const widget = document.createElement("snkisk-status");
    widget.setAttribute("service", "minecraft");
    widget.setAttribute("managed", "");
    widget.setAttribute("variant", "compact");
    (link.closest("p") ?? link).before(widget);
    syncFooterStatus();
    if (document.querySelector("script[data-status-module]")) return;
    const script = document.createElement("script");
    script.type = "module";
    script.dataset['statusModule'] = "";
    script.referrerPolicy = "no-referrer";
    script.src = "/assets/status/widget-1.1.0.js";
    document.head.append(script);
}

document.addEventListener("sitepreferenceschange", syncFooterStatus);

async function includeFooter(target: HTMLElement, path: string) {
    try {
        await window.SiteComponentInclude.loadIntoTarget(target, path);

        renderFooterLinks(target);
        loadFooterStatus(target);
        document.dispatchEvent(new CustomEvent("sitepreferencescontentready", { detail: { target } }));
    } catch (error) {
        console.error(error);
    }
}

document.addEventListener("DOMContentLoaded", async () => {
    const includeTargets = [
        ...document.querySelectorAll<HTMLElement>("[data-footer-include]"),
    ];

    const footerTarget = document.getElementById("footer");
    if (footerTarget && !footerTarget.dataset['footerInclude']) {
        footerTarget.dataset['footerInclude'] = "components/footer.html";
        includeTargets.push(footerTarget);
    }

    await Promise.all(
        includeTargets.map((target) => {
            const path = target.dataset['footerInclude'];
            if (path !== undefined) return includeFooter(target, path);
            return Promise.resolve();
        })
    );
});
