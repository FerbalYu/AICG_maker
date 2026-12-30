import { useState } from 'react';
import { CharacterPicker } from './CharacterPicker';
import './CharactersView.css';

/**
 * 顶部入口「人物原型」：把生成栏里的人物库铺成一页，供独立管理。
 * 这里不做选择——选择发生在生成栏与讲古漫剧的镜头里，两边取的是同一份数据。
 */
export function CharactersView({ onBack }: { onBack(): void }) {
  // 选择状态在这页没有意义，但还是得给组件一个受控值，免得它自己去推进。
  const [selected] = useState<string[]>([]);
  return <main className="characters-page">
    <header className="characters-header">
      <button type="button" className="ghost-btn" onClick={onBack}>← 素材库</button>
      <div><h1>人物原型</h1><p>人物库由所有生成共用：生成栏的「人物原型」按钮和讲古漫剧的镜头都从这里取外观与声音。</p></div>
    </header>
    <CharacterPicker variant="page" selected={selected} onChange={() => undefined} onRequestClose={onBack} />
  </main>;
}
