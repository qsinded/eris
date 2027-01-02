# Eris Office design (approved in chat, 2027-01-02)

**Why:** the owner runs several Claude conversations and wants to see and steer all of them from one window on the PC.

**Goals**
- A native Rust window, drawn from the owner's sketch: Add agent and Remove agent on top, Home and Focus on the left, a grid of named tables with a small cat agent at each.
- Home shows every agent, its state and its latest line. Focus shows one full conversation with message box, stop, approvals and questions.
- An agent can message another agent. The message shows at both tables.
- Light violet and black. A waiting cat also raises its hand, so color is never the only sign.

**Non-goals:** typing into a chat that is open in a terminal, an office view on the phone, more than one owner.

**Would be a failure if:** agents loop and burn usage, one agent's message counts as the owner's permission, or removing an agent deletes its conversation.

**Rules**
- Up to 6 Claudes at once. An agent idle for 10 minutes sleeps (its process closes) and wakes on the next message.
- Each message from the owner allows at most 6 messages between agents, in total. Then they wait for the owner.
- A message from an agent is sent with origin `peer`, never as the owner.
- A working or waiting agent cannot be removed. The conversation stays saved.

**Approaches considered**
1. Rust window, Eris runs the agents: **picked**. Phone and office share conversations and approvals.
2. All in Rust without Eris: saves about 80 MB, but approvals, questions and stop would be rebuilt and the phone would not see the work.
