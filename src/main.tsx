import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { NotificationHost } from './NotificationHost.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    {/* 通知挂在应用之外：切换视图（画廊 / 长视频 / 接口配置 / 详情）都不会把它卸载，
        失败提示因此不会随页面切换而消失。 */}
    <NotificationHost />
  </StrictMode>,
)
