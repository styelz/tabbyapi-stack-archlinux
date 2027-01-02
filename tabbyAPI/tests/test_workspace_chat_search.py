"""SearchChats stays inside one Code workspace and one user."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from ui import chats, code_agent, workspace
from ui.chats import search_workspace_chats, workspace_chat_ids


def _store(chats_rows, active="t2"):
    return {
        "activeId": active,
        "chats": chats_rows,
        "lastByMode": {"chat": "", "code": active},
    }


class WorkspaceChatSearchTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        folder = Path(self.tmp.name)
        chats.set_chats_dir(folder / "chats")
        workspace.set_workspaces_dir(folder / "ws")
        chats.save_store(
            "alice",
            _store(
                [
                    {
                        "id": "w1",
                        "mode": "code",
                        "title": "Harbor site",
                        "messages": [
                            {
                                "role": "user",
                                "content": "Build a harbor landing page with navy headers.",
                            },
                            {
                                "role": "assistant",
                                "content": "Plan: navy headers, hero photo, no canvas art.",
                            },
                        ],
                    },
                    {
                        "id": "t1",
                        "mode": "code",
                        "parentId": "w1",
                        "title": "Nav fix",
                        "messages": [
                            {
                                "role": "user",
                                "content": "The hamburger menu should stay navy.",
                            }
                        ],
                    },
                    {
                        "id": "t2",
                        "mode": "code",
                        "parentId": "w1",
                        "title": "Follow up",
                        "messages": [
                            {
                                "role": "user",
                                "content": "Continue the harbor page from the earlier brief.",
                            }
                        ],
                    },
                    {
                        "id": "w2",
                        "mode": "code",
                        "title": "Other project",
                        "messages": [
                            {
                                "role": "user",
                                "content": "Secret bakery brief with navy cupcakes.",
                            }
                        ],
                    },
                    {
                        "id": "c1",
                        "mode": "chat",
                        "title": "Plain chat",
                        "messages": [
                            {
                                "role": "user",
                                "content": "navy harbor notes from console Chat.",
                            }
                        ],
                    },
                ]
            ),
        )
        chats.save_store(
            "bob",
            _store(
                [
                    {
                        "id": "w1",
                        "mode": "code",
                        "title": "Bob harbor",
                        "messages": [
                            {
                                "role": "user",
                                "content": "Bob private navy harbor brief.",
                            }
                        ],
                    }
                ],
                active="w1",
            ),
        )

    def tearDown(self):
        chats.set_chats_dir(None)
        workspace.set_workspaces_dir(None)
        self.tmp.cleanup()

    def test_workspace_ids_include_root_and_nested(self):
        self.assertEqual(workspace_chat_ids("alice", "t2"), ["w1", "t1", "t2"])
        self.assertEqual(workspace_chat_ids("alice", "w1"), ["w1", "t1", "t2"])

    def test_query_matches_sibling_excerpt(self):
        result = search_workspace_chats(
            "alice", "w1", "navy headers", current_id="t2"
        )
        self.assertIn('Chat "Harbor site" (id w1)', result)
        self.assertIn("navy headers", result.lower())
        self.assertNotIn("Follow up", result)
        self.assertNotIn("bakery", result.lower())
        self.assertNotIn("console Chat", result)

    def test_current_chat_is_omitted(self):
        result = search_workspace_chats(
            "alice", "w1", "hamburger", current_id="t1"
        )
        self.assertIn("No matches in other chats", result)
        self.assertIn("current chat", result.lower())
        sibling = search_workspace_chats(
            "alice", "w1", "hamburger", current_id="t2"
        )
        self.assertIn('Chat "Nav fix" (id t1)', sibling)
        self.assertIn("hamburger", sibling.lower())

    def test_no_cross_workspace_or_user_leak(self):
        other = search_workspace_chats(
            "alice", "w1", "bakery", current_id="t2"
        )
        self.assertIn("No matches", other)
        self.assertNotIn("cupcakes", other.lower())
        leaked = search_workspace_chats(
            "alice", "w1", "Bob private", current_id="t2"
        )
        self.assertIn("No matches", leaked)
        self.assertNotIn("Bob private", leaked)
        bob = search_workspace_chats("bob", "w1", "navy harbor", current_id="w1")
        self.assertIn("No matches", bob)
        self.assertNotIn("Harbor site", bob)

    def test_execute_tool_search_chats_is_readonly(self):
        label, result, change = code_agent.execute_tool(
            "alice",
            "w1",
            "SearchChats",
            {"query": "navy headers"},
            agent="ask",
            current_chat_id="t2",
        )
        self.assertEqual(label, "Searching chats")
        self.assertIn("Harbor site", result)
        self.assertEqual(change, {})
        missing, err, _ = code_agent.execute_tool(
            "alice",
            "w1",
            "SearchChats",
            {},
            agent="plan",
            current_chat_id="t2",
        )
        self.assertEqual(missing, "Tool error")
        self.assertIn("query is required", err)
