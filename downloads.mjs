const repository = "Mufi-Lang/Studio";

async function linkReleaseDownloads() {
  const response = await fetch(`https://api.github.com/repos/${repository}/releases`);
  if (!response.ok) return;

  const releases = await response.json();
  const preview = releases.find((release) =>
    release.prerelease && !release.draft && /^next-experimental-\d+$/.test(release.tag_name)
  );
  const stable = releases.find((release) =>
    !release.prerelease && !release.draft && /^v\d+\.\d+\.\d+$/.test(release.tag_name)
  );
  const selected = stable ?? preview;
  if (!selected) return;
  document.querySelector("#desktop-release-channel").textContent = stable
    ? `Stable release ${stable.tag_name}` : "Next preview build";

  for (const link of document.querySelectorAll("[data-asset]")) {
    const asset = selected.assets.find(({ name }) => name.endsWith(link.dataset.asset));
    if (asset?.browser_download_url.startsWith(`https://github.com/${repository}/releases/download/`)) {
      link.href = asset.browser_download_url;
    }
  }
}

// Keep the release page links if GitHub's API is unavailable.
linkReleaseDownloads().catch(() => {});
