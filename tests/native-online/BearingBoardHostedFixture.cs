// Run in a disposable checkout of Platform.Tests with the K3s-generated
// authority at tests/Platform.Tests/Fixtures/BearingBoardAuthority.js.
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Platform.Application.Services;
using Platform.Domain.Entities;
using Platform.Persistence;
using Xunit;

namespace Platform.Tests.Integration;

public sealed class BearingBoardHostedFixture : IClassFixture<CustomWebApplicationFactory>
{
    private readonly CustomWebApplicationFactory _factory;

    public BearingBoardHostedFixture(CustomWebApplicationFactory factory) => _factory = factory;

    [Fact]
    public async Task RankedBearingBoardUsesTheHostedScriptAndPersistsBothRatings()
    {
        var alpha = Guid.NewGuid();
        var beta = Guid.NewGuid();
        var slug = $"bearing-{Guid.NewGuid():N}";
        var script = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Fixtures", "BearingBoardAuthority.js"));
        using (var setup = _factory.Services.CreateScope())
        {
            var db = setup.ServiceProvider.GetRequiredService<StarhermitDbContext>();
            db.Users.AddRange(CreateUser(alpha), CreateUser(beta));
            await db.SaveChangesAsync();
            await setup.ServiceProvider.GetRequiredService<GameService>().ProvisionFromRepoAsync(
                alpha, slug, "Bearing Board fixture", script, "", default,
                "matchmaking.max_wait_seconds=60\nmatchmaking.ai_players=0");
        }

        using var first = Client(alpha);
        using var second = Client(beta);
        Assert.Equal("queued", (await Enqueue(first, slug)).GetProperty("status").GetString());
        var ticket = await Enqueue(second, slug);
        Assert.Equal("matched", ticket.GetProperty("status").GetString());
        var id = ticket.GetProperty("sessionId").GetGuid();
        Assert.Equal(1500, await Rating(first, slug));
        Assert.Equal(1500, await Rating(second, slug));

        using (var playing = _factory.Services.CreateScope())
        {
            var db = playing.ServiceProvider.GetRequiredService<StarhermitDbContext>();
            var session = await db.GameSessions.AsNoTracking().SingleAsync(row => row.Id == id);
            using var state = JsonDocument.Parse(session.SessionStateJson);
            var version = state.RootElement.GetProperty("version").GetInt32();
            Assert.True(state.RootElement.GetProperty("options").GetProperty("rated").GetBoolean());
            Assert.Equal(3, state.RootElement.GetProperty("series").GetProperty("target").GetInt32());
            var action = JsonSerializer.SerializeToElement(new { type = "concede", version });
            await playing.ServiceProvider.GetRequiredService<GameService>().HandlePlayerMessageAsync(id, beta, action, default);
        }

        await _factory.Services.GetRequiredService<GameBookkeepingFlusher>().FlushAsync(default);
        using var reading = _factory.Services.CreateScope();
        var final = reading.ServiceProvider.GetRequiredService<StarhermitDbContext>();
        var definition = await final.GameDefinitions.SingleAsync(row => row.Slug == slug);
        var states = await final.GamePlayerStates.Where(row => row.GameDefinitionId == definition.Id).ToListAsync();
        Assert.Equal(2, states.Count);
        Assert.Equal(1516m, states.Single(row => row.UserId == alpha).Elo);
        Assert.Equal(1484m, states.Single(row => row.UserId == beta).Elo);
        foreach (var state in states)
        {
            using var document = JsonDocument.Parse(state.StateJson);
            Assert.Equal((int)state.Elo, document.RootElement.GetProperty("elo").GetInt32());
            Assert.Equal(1, document.RootElement.GetProperty("matches").GetInt32());
        }
        var completed = await final.GameSessions.SingleAsync(row => row.Id == id);
        Assert.NotNull(completed.FinishedAt);
        using var result = JsonDocument.Parse(completed.ResultJson!);
        Assert.Equal(alpha, result.RootElement.GetProperty("winnerUserId").GetGuid());
        Assert.Equal(1516, await Rating(first, slug));
        Assert.Equal(1484, await Rating(second, slug));
    }

    private static User CreateUser(Guid id) => new()
    {
        Id = id,
        Username = $"fixture-{id:N}",
        Email = $"{id:N}@example.test"
    };

    private HttpClient Client(Guid user)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("Authorization", TestTokenHelper.CreateTokenWithUserId(user));
        return client;
    }

    private static async Task<JsonElement> Enqueue(HttpClient client, string slug)
    {
        using var response = await client.PostAsync($"/api/v1/games/{slug}/matchmaking?queue=duel", null);
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    private static async Task<int> Rating(HttpClient client, string slug)
        => (await client.GetFromJsonAsync<JsonElement>($"/api/v1/games/{slug}"))
            .GetProperty("me").GetProperty("elo").GetInt32();
}
