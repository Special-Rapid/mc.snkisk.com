function renderCtaContent(ctaTarget: HTMLElement) {
    let raw = ctaTarget.dataset['ctaConfig'];

    const kicker = ctaTarget.querySelector<HTMLElement>(".cta-kicker");
    const title = ctaTarget.querySelector<HTMLElement>(".cta-title");
    const body = ctaTarget.querySelector<HTMLElement>(".cta-body");
    const sub = ctaTarget.querySelector<HTMLElement>(".cta-sub");
    const primary = ctaTarget.querySelector<HTMLAnchorElement>(".cta-primary");
    const secondary = ctaTarget.querySelector<HTMLAnchorElement>(".cta-secondary");

    if (!raw && ctaTarget.dataset['ctaTitle']) {
        raw = JSON.stringify({
            kicker: ctaTarget.dataset['ctaKicker'],
            title: ctaTarget.dataset['ctaTitle'],
            body: ctaTarget.dataset['ctaBody'],
            sub: ctaTarget.dataset['ctaSub'],
            primary: {
                text: ctaTarget.dataset['ctaPrimaryText'],
                href: ctaTarget.dataset['ctaPrimaryHref'],
                target: ctaTarget.dataset['ctaPrimaryTarget'],
                rel: ctaTarget.dataset['ctaPrimaryRel'],
            },
            secondary: {
                text: ctaTarget.dataset['ctaSecondaryText'],
                href: ctaTarget.dataset['ctaSecondaryHref'],
                target: ctaTarget.dataset['ctaSecondaryTarget'],
                rel: ctaTarget.dataset['ctaSecondaryRel'],
            },
        });
    }

    if (!raw) return;

    try {
        const config = parseSiteCtaConfig(raw);

        if (kicker) {
            if (config.kicker) {
                kicker.style.display = "";
                setSafeText(kicker, config.kicker);
            } else {
                kicker.style.display = "none";
            }
        }

        if (title && config.title) setSafeText(title, config.title);
        if (body && config.body) setSafeText(body, config.body);

        if (sub) {
            if (config.sub) {
                sub.style.display = "";
                setSafeText(sub, config.sub);
            } else {
                sub.style.display = "none";
            }
        }

        applySafeLink(primary, config.primary);
        applySafeLink(secondary, config.secondary);
    } catch (error) {
        console.error("Invalid data-cta-config:", error);
    }
}

async function includeCta(target: HTMLElement, path: string) {
    try {
        await window.SiteComponentInclude.loadIntoTarget(target, path);

        renderCtaContent(target);
        document.dispatchEvent(new CustomEvent("sitepreferencescontentready", { detail: { target } }));
    } catch (error) {
        console.error(error);
    }
}

document.addEventListener("DOMContentLoaded", async () => {
    const includeTargets = [...document.querySelectorAll<HTMLElement>("[data-cta-include]")];

    const ctaTarget = document.getElementById("cta");
    if (ctaTarget && !ctaTarget.dataset['ctaInclude']) {
        ctaTarget.dataset['ctaInclude'] = "components/cta.html";
        includeTargets.push(ctaTarget);
    }

    await Promise.all(
        includeTargets.map((target) => {
            const path = target.dataset['ctaInclude'];
            if (path !== undefined) return includeCta(target, path);
            return Promise.resolve();
        })
    );
});
