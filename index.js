
const { Client, GatewayIntentBits, Partials, Collection, PermissionsBitField, ChannelType, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle } = require("discord.js");
const { REST } = require("@discordjs/rest");
const { Routes } = require("discord-api-types/v10");

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMessageReactions,
  ],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction],
});

const commands = [
  {
    name: "setup",
    description: "Sets up the ticket system for your server.",
  },
  {
    name: "newticket",
    description: "Creates a new support ticket.",
  },
  {
    name: "closeticket",
    description: "Closes the current ticket channel.",
    options: [
      {
        name: "reason",
        description: "Reason for closing the ticket.",
        type: 3, // String
        required: false,
      },
    ],
  },
  {
    name: "addmember",
    description: "Adds a user to the current ticket.",
    options: [
      {
        name: "user",
        description: "The user to add.",
        type: 6, // User
        required: true,
      },
    ],
  },
  {
    name: "removemember",
    description: "Removes a user from the current ticket.",
    options: [
      {
        name: "user",
        description: "The user to remove.",
        type: 6, // User
        required: true,
      },
    ],
  },
];

const clientId = process.env.CLIENT_ID;
const guildId = process.env.GUILD_ID; // This should be dynamic or for dev

client.on("ready", async () => {
  console.log(`Logged in as ${client.user.tag}!`);

  const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);

  try {
    console.log("Started refreshing application (/) commands.");

    await rest.put(Routes.applicationCommands(clientId), {
      body: commands,
    });
    console.log("Successfully reloaded application (/) commands.");
  } catch (error) {
    console.error(error);
  }
});

// Basic in-memory storage for simplicity. In a real bot, use a database.
const guildSettings = new Collection(); // guildId -> { ticketCategoryId, transcriptChannelId, staffRoles: [] }
const userTickets = new Collection(); // userId -> count

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isCommand()) return;

  const { commandName, guild, member, user } = interaction;

  if (commandName === "setup") {
    if (!member.permissions.has(PermissionsBitField.Flags.Administrator)) {
      return interaction.reply({ content: "You need to be an administrator to set up the ticket system.", ephemeral: true });
    }

    const setupEmbed = new EmbedBuilder()
      .setTitle("Ticket System Setup")
      .setDescription("Welcome to the Ticket System setup! Please use the buttons below to configure your system.")
      .setColor("Blue");

    const setupRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("setup_category").setLabel("Set Ticket Category").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("setup_transcript").setLabel("Set Transcript Channel").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("setup_staff_role").setLabel("Add Staff Role").setStyle(ButtonStyle.Primary)
    );

    await interaction.reply({ embeds: [setupEmbed], components: [setupRow], ephemeral: true });
  } else if (commandName === "newticket") {
    const settings = guildSettings.get(guild.id);
    if (!settings || !settings.ticketCategoryId) {
      return interaction.reply({ content: "The ticket system is not set up yet. An administrator needs to run /setup.", ephemeral: true });
    }

    const currentTickets = userTickets.get(user.id) || 0;
    if (currentTickets >= 3) { // Example: Max 3 tickets per user
      return interaction.reply({ content: "You have too many open tickets. Please close existing ones before creating new.", ephemeral: true });
    }

    const modal = new ModalBuilder()
      .setCustomId("new_ticket_modal")
      .setTitle("Create New Ticket");

    const reasonInput = new TextInputBuilder()
      .setCustomId("ticket_reason")
      .setLabel("What is the reason for this ticket?")
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true);
    
    const firstActionRow = new ActionRowBuilder().addComponents(reasonInput);

    modal.addComponents(firstActionRow);

    await interaction.showModal(modal);

  } else if (commandName === "closeticket") {
    const settings = guildSettings.get(guild.id);
    if (!settings || !settings.ticketCategoryId) {
      return interaction.reply({ content: "The ticket system is not set up yet.", ephemeral: true });
    }

    const ticketCategory = guild.channels.cache.get(settings.ticketCategoryId);
    if (!ticketCategory || interaction.channel.parentId !== ticketCategory.id) {
      return interaction.reply({ content: "This command can only be used in a ticket channel.", ephemeral: true });
    }
    
    const isStaff = member.permissions.has(PermissionsBitField.Flags.ManageChannels) ||
                    settings.staffRoles.some(roleId => member.roles.cache.has(roleId));

    const isTicketCreator = interaction.channel.topic && interaction.channel.topic.includes(`Creator: ${user.id}`);

    if (!isStaff && !isTicketCreator) {
        return interaction.reply({ content: "You do not have permission to close this ticket.", ephemeral: true });
    }

    await interaction.deferReply({ ephemeral: true });

    const messages = await interaction.channel.messages.fetch({ limit: 100 });
    let transcript = `Ticket Transcript for #${interaction.channel.name}\n\n`;
    messages.reverse().forEach(msg => {
      transcript += `[${new Date(msg.createdTimestamp).toLocaleString()}] ${msg.author.tag}: ${msg.content}\n`;
    });

    if (settings.transcriptChannelId) {
      const transcriptChannel = guild.channels.cache.get(settings.transcriptChannelId);
      if (transcriptChannel && transcriptChannel.type === ChannelType.GuildText) {
        const transcriptEmbed = new EmbedBuilder()
          .setTitle(`Ticket #${interaction.channel.name} Closed`)
          .setDescription(`Closed by: ${member.user.tag}\nReason: ${interaction.options.getString("reason") || "No reason provided."}`)
          .setColor("Red")
          .setTimestamp();

        await transcriptChannel.send({ embeds: [transcriptEmbed], files: [{ attachment: Buffer.from(transcript), name: `ticket-${interaction.channel.name}-transcript.txt` }] });
      }
    }

    const creatorIdMatch = interaction.channel.topic ? interaction.channel.topic.match(/Creator: (\d+)/) : null;
    if (creatorIdMatch && creatorIdMatch[1]) {
      const creatorId = creatorIdMatch[1];
      userTickets.set(creatorId, (userTickets.get(creatorId) || 1) - 1);
    }

    await interaction.channel.delete();
    await interaction.editReply({ content: "Ticket closed and transcript saved (if configured)." });

  } else if (commandName === "addmember") {
    const settings = guildSettings.get(guild.id);
    if (!settings || !settings.ticketCategoryId) {
      return interaction.reply({ content: "The ticket system is not set up yet.", ephemeral: true });
    }
    const ticketCategory = guild.channels.cache.get(settings.ticketCategoryId);
    if (!ticketCategory || interaction.channel.parentId !== ticketCategory.id) {
      return interaction.reply({ content: "This command can only be used in a ticket channel.", ephemeral: true });
    }

    const userToAdd = interaction.options.getUser("user");
    if (!userToAdd) {
        return interaction.reply({ content: "Please specify a user to add.", ephemeral: true });
    }

    const isStaff = member.permissions.has(PermissionsBitField.Flags.ManageChannels) ||
                    settings.staffRoles.some(roleId => member.roles.cache.has(roleId));
    const isTicketCreator = interaction.channel.topic && interaction.channel.topic.includes(`Creator: ${user.id}`);

    // Only staff or the ticket creator can add members
    if (!isStaff && !isTicketCreator) {
        return interaction.reply({ content: "You do not have permission to add members to this ticket.", ephemeral: true });
    }

    try {
        await interaction.channel.permissionOverwrites.edit(userToAdd.id, {
            ViewChannel: true,
            SendMessages: true,
            ReadMessageHistory: true,
        });
        await interaction.reply({ content: `Successfully added ${userToAdd.tag} to the ticket.`, ephemeral: true });
    } catch (error) {
        console.error("Error adding member to ticket:", error);
        await interaction.reply({ content: "There was an error while trying to add the user.", ephemeral: true });
    }
  
  } else if (commandName === "removemember") {
       const settings = guildSettings.get(guild.id);
    if (!settings || !settings.ticketCategoryId) {
      return interaction.reply({ content: "The ticket system is not set up yet.", ephemeral: true });
    }
    const ticketCategory = guild.channels.cache.get(settings.ticketCategoryId);
    if (!ticketCategory || interaction.channel.parentId !== ticketCategory.id) {
      return interaction.reply({ content: "This command can only be used in a ticket channel.", ephemeral: true });
    }

    const userToRemove = interaction.options.getUser("user");
    if (!userToRemove) {
        return interaction.reply({ content: "Please specify a user to remove.", ephemeral: true });
    }

    const isStaff = member.permissions.has(PermissionsBitFilter.Flags.ManageChannels) ||
                    settings.staffRoles.some(roleId => member.roles.cache.has(roleId));
    const isTicketCreator = interaction.channel.topic && interaction.channel.topic.includes(`Creator: ${user.id}`);

    // Only staff or the ticket creator can remove members
    if (!isStaff && !isTicketCreator) {
        return interaction.reply({ content: "You do not have permission to remove members from this ticket.", ephemeral: true });
    }

    try {
        await interaction.channel.permissionOverwrites.delete(userToRemove.id);
        await interaction.reply({ content: `Successfully removed ${userToRemove.tag} from the ticket.`, ephemeral: true });
    } catch (error) {
        console.error("Error removing member from ticket:", error);
        await interaction.reply({ content: "There was an error while trying to remove the user.", ephemeral: true });
    }
  }
});

client.on("interactionCreate", async (interaction) => {
  if (interaction.isButton()) {
    const { customId, guild, message, member } = interaction;
    const settings = guildSettings.get(guild.id) || {};

    if (customId === "setup_category") {
      await interaction.deferReply({ ephemeral: true });
      const category = await guild.channels.create({
        name: "Tickets",
        type: ChannelType.GuildCategory,
        permissionOverwrites: [
          { id: guild.id, deny: [PermissionsBitField.Flags.ViewChannel] },
          { id: client.user.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.ManageChannels] },
        ],
      });
      settings.ticketCategoryId = category.id;
      guildSettings.set(guild.id, settings);
      await interaction.editReply({ content: `Ticket category created: ${category.name}` });
    } else if (customId === "setup_transcript") {
      const modal = new ModalBuilder()
        .setCustomId("modal_transcript_channel")
        .setTitle("Set Transcript Channel");

      const channelInput = new TextInputBuilder()
        .setCustomId("txt_transcript_channel_id")
        .setLabel("Transcript Channel ID")
        .setStyle(TextInputStyle.Short)
        .setRequired(true);

      const firstActionRow = new ActionRowBuilder().addComponents(channelInput);
      modal.addComponents(firstActionRow);

      await interaction.showModal(modal);

    } else if (customId === "setup_staff_role") {
      const modal = new ModalBuilder()
        .setCustomId("modal_staff_role")
        .setTitle("Add Staff Role");

      const roleInput = new TextInputBuilder()
        .setCustomId("txt_staff_role_id")
        .setLabel("Staff Role ID")
        .setStyle(TextInputStyle.Short)
        .setRequired(true);

      const firstActionRow = new ActionRowBuilder().addComponents(roleInput);
      modal.addComponents(firstActionRow);

      await interaction.showModal(modal);
    }
  }

  if (interaction.isModalSubmit()) {
    const { customId, guild, user } = interaction;
    const settings = guildSettings.get(guild.id) || {};

    if (customId === "new_ticket_modal") {
      await interaction.deferReply({ ephemeral: true });
      const reason = interaction.fields.getTextInputValue("ticket_reason");

      const ticketCategory = guild.channels.cache.get(settings.ticketCategoryId);
      if (!ticketCategory) {
        return interaction.editReply({ content: "Ticket category not found. Please run /setup again.", ephemeral: true });
      }

      const ticketChannel = await guild.channels.create({
        name: `ticket-${user.username}`,
        type: ChannelType.GuildText,
        parent: ticketCategory.id,
        topic: `Ticket Creator: ${user.id} | Reason: ${reason}`,
        permissionOverwrites: [
          { id: guild.id, deny: [PermissionsBitField.Flags.ViewChannel] },
          { id: user.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ReadMessageHistory] },
          { id: client.user.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.ManageChannels] },
          ...(settings.staffRoles || []).map(roleId => ({
            id: roleId, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ReadMessageHistory]
          })),
        ],
      });

      const welcomeEmbed = new EmbedBuilder()
        .setTitle("New Ticket Created!")
        .setDescription(`Hello ${user}! A staff member will be with you shortly.\n\nReason: ${reason}`)
        .setColor("Green");

      await ticketChannel.send({ content: `${user}`, embeds: [welcomeEmbed] });
      await interaction.editReply({ content: `Your ticket has been created: ${ticketChannel}`, ephemeral: true });

      userTickets.set(user.id, (userTickets.get(user.id) || 0) + 1);
    } else if (customId === "modal_transcript_channel") {
      await interaction.deferReply({ ephemeral: true });
      const channelId = interaction.fields.getTextInputValue("txt_transcript_channel_id");
      const channel = guild.channels.cache.get(channelId);
      if (channel && channel.type === ChannelType.GuildText) {
        settings.transcriptChannelId = channelId;
        guildSettings.set(guild.id, settings);
        await interaction.editReply({ content: `Transcript channel set to ${channel}.` });
      } else {
        await interaction.editReply({ content: "Invalid channel ID provided. Please ensure it
