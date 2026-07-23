import React from "react";
import ReactDOM from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import "./index.css";
import { Shell } from "./components/Shell";
import { ToastProvider } from "./components/ui";
import ExplorePage from "./pages/ExplorePage";
import NotesPage from "./pages/NotesPage";
import ProjectsPage from "./pages/ProjectsPage";
import EditorPage from "./pages/EditorPage";
import GraphPage from "./pages/GraphPage";
import InsightsPage from "./pages/InsightsPage";
import StudyPage from "./pages/StudyPage";
import AskPage from "./pages/AskPage";
import NotebookLMPage from "./pages/NotebookLMPage";
import SettingsPage from "./pages/SettingsPage";

function Layout({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <Shell>{children}</Shell>
    </ToastProvider>
  );
}

const router = createBrowserRouter([
  { path: "/", element: <Layout><ExplorePage /></Layout> },
  { path: "/notes", element: <Layout><NotesPage /></Layout> },
  { path: "/projects", element: <Layout><ProjectsPage /></Layout> },
  { path: "/note/*", element: <Layout><EditorPage /></Layout> },
  { path: "/graph", element: <Layout><GraphPage /></Layout> },
  { path: "/insights", element: <Layout><InsightsPage /></Layout> },
  { path: "/study", element: <Layout><StudyPage /></Layout> },
  { path: "/ask", element: <Layout><AskPage /></Layout> },
  { path: "/notebooklm", element: <Layout><NotebookLMPage /></Layout> },
  { path: "/settings", element: <Layout><SettingsPage /></Layout> },
]);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <RouterProvider router={router} />
  </React.StrictMode>
);
