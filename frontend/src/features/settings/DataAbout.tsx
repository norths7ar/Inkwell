import packageMetadata from "../../../package.json";
import { DataServicePanel } from "./SettingsData";
import "./settings-content.css";

const projectUrl = "https://github.com/norths7ar/Inkwell";

export function DataAbout() {
  return (
    <div className="data-about">
      <DataServicePanel />
      <footer className="about-brand" aria-label="关于墨匣">
        <img src="/inkwell.svg?v=2" width="44" height="44" alt="" />
        <h2>墨匣</h2>
        <p className="about-version">Inkwell v{packageMetadata.version}</p>
        <p className="about-meta">
          <a href={projectUrl} target="_blank" rel="noreferrer">
            项目主页
          </a>
          <a href={`${projectUrl}/blob/main/LICENSE`} target="_blank" rel="noreferrer">
            Apache-2.0
          </a>
          <span>© 2026 norths7ar</span>
        </p>
        <details className="about-fonts">
          <summary>字体与许可</summary>
          <p className="about-meta">
            <span>本软件使用</span>
            <a href="/licenses/lxgw-wenkai-lite-OFL.txt" target="_blank" rel="noreferrer">
              霞鹜文楷
            </a>
            <a href="/licenses/noto-serif-sc-OFL.txt" target="_blank" rel="noreferrer">
              Noto 宋体
            </a>
            <a href="/licenses/noto-sans-sc-OFL.txt" target="_blank" rel="noreferrer">
              Noto 黑体
            </a>
            <a href="/licenses/MiSans-license.pdf" target="_blank" rel="noreferrer">
              MiSans（小米）
            </a>
          </p>
        </details>
      </footer>
    </div>
  );
}
